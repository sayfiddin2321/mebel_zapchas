from django.db import models
from django.utils import timezone


class AIProviderKey(models.Model):
    """
    Super Admin panelidan ulanadigan ko'p kalitli va ko'p provayderli AI havzasi.
    Istalgancha AI API kaliti (Gemini, Groq, OpenAI, Claude, DeepSeek, Grok, Mistral,
    Cerebras, Together, OpenRouter yoki istalgan OpenAI-mos server) ulanadi.
    Barcha teng ustuvorlikdagi kalitlar o'rtasida so'rovlar qat'iy teng (atomic round-robin)
    taqsimlanadi; biri limitga yetsa avtomatik tanaffusga olinib, 0.1s da keyingisi yopib ketadi.
    """

    PROVIDER_CHOICES = [
        ("OVOZAI", "OvozAI (O'zbekcha ovozli savdo — STT)"),
        ("GEMINI", "Google Gemini (Matn, Ovoz, Rasm, Qidiruv)"),
        ("GROQ", "Groq (O'ta tezkor / Bepul limit)"),
        ("OPENAI", "OpenAI / ChatGPT (Matn, Rasm, Ovoz)"),
        ("ANTHROPIC", "Anthropic Claude (Matn, Rasm)"),
        ("DEEPSEEK", "DeepSeek (Arzon va kuchli)"),
        ("XAI", "xAI Grok (Matn, Rasm)"),
        ("MISTRAL", "Mistral AI (Tezkor / Bepul)"),
        ("CEREBRAS", "Cerebras (O'ta tezkor / Bepul)"),
        ("TOGETHER", "Together AI (Ochiq modellar)"),
        ("OPENROUTER", "OpenRouter (100+ model bitta kalitda)"),
        ("CUSTOM", "Boshqa AI (Istalgan OpenAI-mos API / Ollama / Qwen)"),
    ]

    name = models.CharField(max_length=120, help_text="Masalan: Gemini #1, Groq #2, DeepSeek #3")
    provider = models.CharField(max_length=20, choices=PROVIDER_CHOICES, default="GEMINI")
    api_key = models.CharField(max_length=500)
    model_name = models.CharField(max_length=160, blank=True, default="", help_text="Bo'sh qoldirilsa eng optimal model tanlanadi")
    base_url = models.CharField(max_length=300, blank=True, default="", help_text="Maxsus/Custom AI uchun API manzili")
    priority = models.PositiveSmallIntegerField(default=1, help_text="1 = eng birinchi; teng bo'lsa barchasi teng taqsimlanadi")
    daily_limit = models.PositiveIntegerField(default=0, help_text="0 = cheklanmagan; kunlik so'rov chegarasi")
    is_active = models.BooleanField(default=True)

    # Jonli statistika va avtomatik sog'liq nazorati
    total_requests = models.PositiveIntegerField(default=0)
    today_requests = models.PositiveIntegerField(default=0)
    today_date = models.DateField(null=True, blank=True)
    error_count = models.PositiveIntegerField(default=0)
    last_used_at = models.DateTimeField(null=True, blank=True)
    last_error = models.CharField(max_length=300, blank=True, default="")
    cooldown_until = models.DateTimeField(null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["priority", "id"]

    def __str__(self):
        return f"{self.name} ({self.provider})"

    def masked_key(self) -> str:
        k = (self.api_key or "").strip()
        if len(k) <= 10:
            return "*" * len(k)
        return f"{k[:6]}...{k[-4:]}"

    @property
    def effective_today_requests(self) -> int:
        return self.today_requests if self.today_date == timezone.localdate() else 0

    @property
    def is_in_cooldown(self) -> bool:
        return bool(self.cooldown_until and self.cooldown_until > timezone.now())

    @property
    def cooldown_seconds_left(self) -> int:
        if not self.cooldown_until:
            return 0
        diff = int((self.cooldown_until - timezone.now()).total_seconds())
        return max(0, diff)
