import unittest
from unittest.mock import patch

from app.analysis.ranker import analyse_and_rank
from app.analysis.signals import detect_indicators, parse_headline
from app.config import Settings
from app.models import Commenter
from app.trust.grounding import check_claims


class ClassificationTests(unittest.TestCase):
    def test_shorter_fields_and_paraphrases(self):
        source = "Former Principal | School Improvement Consultant working with 40+ CBSE schools | Pune, India"
        claims = dict(current_role="School consultant", location="India",
                      indicators=["ex-principal", "works with multiple schools", "CBSE consultant", "40+ schools"],
                      explanation="A former principal who works with 40+ schools.")
        self.assertEqual(check_claims(claims, source), (claims, []))
        source = "Director - Academics, Greenfield School Group (12 campuses) | Bengaluru"
        claims = dict(current_role="Academic Director", organisation="greenfield school group",
                      indicators=["12 campuses"], explanation="Director of 25 campuses.")
        row, dropped = check_claims(claims, source)
        self.assertEqual(len(dropped), 1)
        self.assertEqual(row["explanation"], "")
        self.assertEqual(row["organisation"], claims["organisation"])

    def test_activities_and_qualifications(self):
        for value in ("N/A", "synthetic", "B.Tech 2027", "MBA", "Grade 5 Mathematics",
                      "Selling to school chains in India", "Working with multiple schools"):
            source = "Teacher, " + value
            self.assertEqual(parse_headline(source)["organisation"], "", value)
            self.assertEqual(check_claims({"organisation": value}, source)[0]["organisation"], "")
        self.assertEqual(parse_headline("Trustee, Sunrise Education Trust (synthetic)")["organisation"],
                         "Sunrise Education Trust")
        row, dropped = check_claims(dict(indicators=["Mathematics teacher"],
                                         explanation="Grade 5 mathematics teacher."), "Teacher, Grade 5 Mathematics")
        self.assertFalse(dropped)

    @patch("app.analysis.ranker.classify")
    def test_profile_specific_locations_and_claims(self, classify):
        people = [Commenter(name="Test A", profile_url="", headline="K12 EdTech Sales Lead | Selling to school chains in India"),
                  Commenter(name="Test B", profile_url="", headline="School Partnerships Manager - works with 200+ schools across Maharashtra")]
        classify.return_value = {
            0: dict(score=45, location="India", organisation="Selling to school chains in India",
                    explanation="Sells to school chains in India.", indicators=["200+ schools"]),
            1: dict(score=80, location="Maharashtra", indicators=["works with multiple schools"],
                    explanation="Based in Maharashtra and owns 200+ schools."),
        }
        a, b = people
        analyse_and_rank(people, "schools", Settings(ai_provider="ollama", gemini_api_key="", apify_token=""))
        self.assertEqual((a.location, b.location), ("India", "Maharashtra"))
        self.assertFalse(a.organisation)
        self.assertNotIn("200+ schools", a.indicators)
        self.assertEqual(a.explanation, "Sells to school chains in India.")
        self.assertIn("works with multiple schools", b.indicators)
        self.assertNotIn("owns", b.explanation)

    def test_no_promotion_or_invented_numbers(self):
        source = "Former Principal | Consultant working with 40+ CBSE schools"
        claims = dict(current_role="Principal", indicators=["Principal", "400+ schools"],
                      explanation="Former principal who works with 50+ schools.")
        row, dropped = check_claims(claims, source)
        self.assertEqual(len(dropped), 4)
        self.assertFalse(row["explanation"])
        for title in ("Assistant Principal", "Vice Principal", "Former School Principal", "Principal Engineer"):
            row, _ = check_claims({"current_role": "Principal"}, title)
            self.assertFalse(row["current_role"], title)
        row, dropped = check_claims({"indicators": ["former principal"]}, "Consultant",
                                    ["As an ex-principal I can confirm this."])
        self.assertFalse(dropped)

    def test_headline_boundaries(self):
        self.assertEqual(parse_headline("Director (K12, CBSE), Horizon School | Pune, India"),
                         dict(current_role="Director (K12, CBSE)", organisation="Horizon School",
                              location="Pune, India"))
        self.assertEqual(parse_headline("Horizon School | Principal | Mumbai"),
                         dict(current_role="Principal", organisation="Horizon School", location="Mumbai"))
        self.assertEqual(parse_headline("Founder, Education Consultant")["organisation"], "")
        self.assertEqual(parse_headline("Customer Success Manager | School ERP Platform")["organisation"], "")
        self.assertEqual(parse_headline("Edupreneur | Founder, BrightStep Schools")["organisation"], "BrightStep Schools")
        for phrase in ("Mentor to principals", "Looking for internships", "Open To Work", "Unknown Place"):
            self.assertEqual(parse_headline("Teacher | " + phrase)["location"], "")

    def test_leadership_requires_evidence(self):
        for headline in ("Director of Engineering", "Founder at Tech Corp", "Management Consultant",
                         "Chairman at Bank", "Principal Engineer", "Career Coach", "Trustee"):
            self.assertEqual(detect_indicators(headline), ([], 0), headline)
        for headline in ("Mentor to principals", "Advisor to the principal", "Teacher working with a principal"):
            self.assertNotIn("Principal / head of school", detect_indicators(headline)[0])
        self.assertNotIn("School partnerships / K12 sales", detect_indicators("K12 Teacher")[0])
        self.assertIn("Principal / head of school", detect_indicators("Principal at Horizon School")[0])
        self.assertIn("School director / academic leadership", detect_indicators("Director, Horizon School")[0])
        self.assertIn("Education consultant / advisor", detect_indicators("Education Consultant")[0])

    def test_partial_or_reassigned_claims(self):
        claims = dict(current_role="Principal", organisation="Blue Hill School Trust", location="Mentor to principals",
                      indicators=["principal", "runs 8 schools", "Teacher"], explanation="Teacher runs 8 schools")
        row, dropped = check_claims(claims, "Teacher at Blue Hill School | Mentor to principals")
        self.assertEqual(row["indicators"], ["Teacher"])
        self.assertEqual(len(dropped), 6)
        self.assertFalse(any(row[k] for k in ("current_role", "organisation", "location", "explanation")))

    @patch("app.analysis.ranker.classify")
    def test_mocked_and_fallback_grounding(self, classify):
        classify.return_value = {0: dict(score=20, current_role="Principal", organisation="River School",
                                         location="Pune", indicators=["School director"],
                                         explanation="Principal leads River School in Pune.")}
        for provider in ("ollama", "gemini"):
            profile = Commenter(name="Pune", profile_url="", headline="Student | Looking for internships",
                                comments=["Our principal at River School is a director."],
                                organisation="Invented", location="Looking for internships")
            settings = Settings(ai_provider=provider, gemini_api_key="", apify_token="")
            analyse_and_rank([profile], "schools", settings)
            self.assertEqual(profile.current_role, "Student")
            self.assertFalse(profile.organisation or profile.location or profile.indicators)
            self.assertIn("TF-IDF", profile.explanation)
            self.assertNotIn("semantic", profile.explanation.lower())
            self.assertNotIn("River School", profile.explanation)
        classify.assert_called_once()
