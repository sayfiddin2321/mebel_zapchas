from types import SimpleNamespace
from unittest.mock import patch

from django.core.cache import cache
from django.test import TestCase, override_settings

from apps.ai_assistant import services
from apps.common.exceptions import BusinessError

CODE = "5000159459228"


def reply(text, *urls):
    data = {"steps": [{"content": [{"type": "text", "text": text, "annotations": [{"type": "url_citation", "url": u, "title": "T"} for u in urls]}]}]}
    return SimpleNamespace(output_text=text, model_dump=lambda mode: data)


@override_settings(AI_WEB_SEARCH=True, GEMINI_API_KEYS=["test"])
class WebBarcodeTests(TestCase):
    def setUp(self):
        cache.clear()

    def ask(self, answer):
        with patch("google.genai.Client") as client:
            client.return_value.interactions.create.return_value = answer
            return services.find_barcode_on_web(CODE), client

    def test_answer_with_source_is_offered_once_and_cached(self):
        hit, _ = self.ask(reply("Twix 50 g", "https://example.com/p"))
        self.assertEqual((hit["found"], hit["name"], hit["source_url"]), (True, "Twix 50 g", "https://example.com/p"))
        again, client = self.ask(reply("Boshqa", "https://example.com/x"))
        self.assertEqual(again, hit)
        client.assert_not_called()

    def test_answer_from_memory_without_source_is_refused(self):
        self.assertEqual(self.ask(reply("Mars Minis 333 g"))[0], {"found": False})

    def test_none_and_internal_codes(self):
        self.assertEqual(self.ask(reply("NONE", "https://example.com"))[0], {"found": False})
        with self.assertRaises(BusinessError):
            services.find_barcode_on_web("2200002010009")

    @override_settings(AI_WEB_SEARCH=False)
    def test_off_by_default(self):
        with self.assertRaises(BusinessError):
            services.find_barcode_on_web(CODE)
