import logging
import time
from concurrent.futures import ThreadPoolExecutor

from django.conf import settings
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.ai_assistant.commands import command_result, parse_command
from apps.ai_assistant.key_pool import (
    PROVIDER_CATALOG,
    _INVALID_MODEL_PLACEHOLDERS,
    _env_gemini_entries,
    detect_provider_from_key,
    get_candidate_keys,
    has_any_ai_key,
    test_provider_key,
)
from apps.ai_assistant.models import AIProviderKey
from apps.ai_assistant.services import (
    answer_report_question,
    find_barcode_on_web,
    generate_daily_insights,
    has_gemini_key,
    identify_product_image,
    parse_sale_command,
    quick_sale_command,
    quick_transcripts,
    scan_invoice_image,
    transcribe_audio,
    use_ai_quota,
)
from apps.common.exceptions import BusinessError
from apps.common.permissions import IsActiveShopMember, IsSuperAdmin, make_employee_permission


logger = logging.getLogger(__name__)

MAX_AUDIO = 5 * 1024 * 1024


def _check_ai_access(request, count=True):
    shop = request.user.shop
    if not shop:
        return None, Response({"detail": "Do'kon topilmadi."}, status=400)
    plan_ok = shop.plan.ai_enabled if shop.plan else True
    if not shop.ai_enabled or not plan_ok:
        return None, Response(
            {"detail": "AI yordamchi ushbu do'kon tarifida yoqilmagan. Super Admin orqali yoqishingiz mumkin."},
            status=403,
        )
    if count:
        if not use_ai_quota(shop):
            return None, Response(
                {"detail": "Bugungi AI so'rovlari tugadi. Skaner va qidiruv orqali savdo davom etadi, AI ertaga yana ishlaydi."},
                status=429,
            )
    return shop, None


class AIStatusView(APIView):
    permission_classes = [IsActiveShopMember]

    def get(self, request):
        shop = request.user.shop
        plan_ok = shop.plan.ai_enabled if (shop and shop.plan) else True
        enabled = bool(shop and shop.ai_enabled and plan_ok)
        return Response(
            {
                "enabled": enabled,
                "gemini_configured": has_any_ai_key("audio") or has_any_ai_key("json"),
                "audio_configured": has_any_ai_key("audio"),
                "web_search": bool(settings.AI_WEB_SEARCH and has_any_ai_key("web_search")),
                "shop_type": shop.shop_type if shop else "BAZA",
            }
        )


class AIParseSaleView(APIView):
    permission_classes = [IsActiveShopMember]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def post(self, request):
        shop, err = _check_ai_access(request, count=False)
        if err:
            return err
        text = str(request.data.get("text") or "")[:1000]
        audio_file = request.FILES.get("audio")
        if audio_file and audio_file.size > MAX_AUDIO:
            return Response({"detail": "Ovoz juda uzun. Qisqaroq ayting."}, status=400)
        # Kunlik chegaraga faqat haqiqiy AI so'rovi kiradi
        if audio_file:
            shop, err = _check_ai_access(request)
            if err:
                return err
            return Response(self._listen(shop, request.user, audio_file.read(), getattr(audio_file, "content_type", "") or "audio/webm"))

        ready = self._without_ai(shop, request.user, text)
        if ready:
            return Response(ready)
        shop, err = _check_ai_access(request)
        if err:
            return err
        return Response(parse_sale_command(shop, text))

    @staticmethod
    def _without_ai(shop, user, text):
        command = parse_command(shop, user, text)
        return command_result(command, text) if command else quick_sale_command(shop, text)

    def _listen(self, shop, user, audio, mime):
        """
        Ikkita AI bir vaqtda eshitadi. Tezkorining matni o'zi tushunarli bo'lsa javob darhol qaytadi,
        bo'lmasa ikkinchisining matni ham olinadi va shundan keyingina tahlil AI'ga boradi.
        """
        started = time.monotonic()
        heard = {}
        result = None
        for is_main, text in quick_transcripts(audio, mime):
            heard[is_main] = text
            result = self._without_ai(shop, user, text)
            if result and not self._nothing_found(result):
                break
        if result is None:
            if heard:
                text, other = heard.get(True) or heard[False], heard.get(False, "") if True in heard else ""
            else:
                text, other = transcribe_audio(audio, mime), ""
            result = self._without_ai(shop, user, text) or parse_sale_command(shop, text, other)
            if not result.get("command") and result.get("engine") != "local":
                # Chala eshitilgan gapni AI taxmin bilan to'ldiradi ("buyr yarim kilo" -> 0.5): kassir tekshirmasdan savatga tushmasin
                for item in result["items"]:
                    item["confidence"] = min(item["confidence"], 0.8)
        logger.info("Ovozli savdo: %.1f s, %s", time.monotonic() - started, result.get("engine"))
        return result

    @staticmethod
    def _nothing_found(result) -> bool:
        """"Bazada topilmadi" degan javob noto'g'ri eshitilgandan ham chiqadi: ikkinchi AI'ni ham kutamiz."""
        command = result.get("command") or {}
        return command.get("answer", "").endswith("topilmadi.") or (
            command.get("action") == "REMOVE_ITEM" and not command.get("product_uuids")
        )


class AIScanInvoiceView(APIView):
    permission_classes = [IsActiveShopMember]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        shop, err = _check_ai_access(request)
        if err:
            return err
        img = request.FILES.get("image")
        if not img:
            return Response({"detail": "Nakladnoy rasmini yuklang."}, status=400)
        if img.size > 12 * 1024 * 1024:
            return Response({"detail": "Rasm hajmi 12 MB dan oshmasligi kerak."}, status=400)
        result = scan_invoice_image(shop, img.read(), img.content_type or "image/jpeg")
        return Response(result)


class AIIdentifyProductView(APIView):
    permission_classes = [IsActiveShopMember]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        shop, err = _check_ai_access(request)
        if err:
            return err
        img = request.FILES.get("image")
        if not img:
            return Response({"detail": "Mahsulot rasmini yuklang."}, status=400)
        if img.size > 12 * 1024 * 1024:
            return Response({"detail": "Rasm hajmi 12 MB dan oshmasligi kerak."}, status=400)
        result = identify_product_image(shop, img.read(), img.content_type or "image/jpeg")
        return Response(result)


class AIFindBarcodeView(APIView):
    """Bazalarda yo'q shtrix-kodni internetdan qidirish (foydalanuvchi tugmani bossagina)."""

    permission_classes = [IsActiveShopMember]

    def post(self, request):
        _, err = _check_ai_access(request)
        if err:
            return err
        return Response(find_barcode_on_web(str(request.data.get("code") or "")[:64]))


class AIInsightsView(APIView):
    permission_classes = [IsActiveShopMember]

    def get(self, request):
        shop, err = _check_ai_access(request, count=False)
        if err:
            return err
        return Response(generate_daily_insights(shop, request.user))


class AIAskReportView(APIView):
    permission_classes = [make_employee_permission("can_view_reports", restrict_read=True)]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def post(self, request):
        shop, err = _check_ai_access(request)
        if err:
            return err
        question = str(request.data.get("question") or "")
        start = parse_date(str(request.data.get("start_date") or ""))
        end = parse_date(str(request.data.get("end_date") or ""))
        audio_file = request.FILES.get("audio")
        if audio_file and audio_file.size > MAX_AUDIO:
            return Response({"detail": "Ovoz juda uzun. Qisqaroq ayting."}, status=400)
        audio_bytes = audio_file.read() if audio_file else None
        audio_mime = getattr(audio_file, "content_type", "audio/webm") or "audio/webm"
        return Response(
            answer_report_question(
                shop,
                request.user,
                question=question,
                start_date=start,
                end_date=end,
                audio_bytes=audio_bytes,
                audio_mime=audio_mime,
            )
        )


class AIProviderKeySerializer(serializers.ModelSerializer):
    masked_key = serializers.SerializerMethodField()
    capabilities = serializers.SerializerMethodField()
    effective_today_requests = serializers.IntegerField(read_only=True)
    is_in_cooldown = serializers.BooleanField(read_only=True)
    cooldown_seconds_left = serializers.IntegerField(read_only=True)
    api_key = serializers.CharField(write_only=True, required=False, allow_blank=True, max_length=500)

    class Meta:
        model = AIProviderKey
        fields = [
            "id",
            "name",
            "provider",
            "api_key",
            "masked_key",
            "capabilities",
            "model_name",
            "base_url",
            "priority",
            "daily_limit",
            "is_active",
            "total_requests",
            "effective_today_requests",
            "error_count",
            "last_used_at",
            "last_error",
            "is_in_cooldown",
            "cooldown_seconds_left",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "total_requests",
            "error_count",
            "last_used_at",
            "last_error",
            "created_at",
            "updated_at",
        ]

    def get_masked_key(self, obj):
        return obj.masked_key()

    def get_capabilities(self, obj):
        return PROVIDER_CATALOG.get(obj.provider, PROVIDER_CATALOG["CUSTOM"]).get("capabilities", ["json"])

    def validate_model_name(self, value):
        cleaned = (value or "").strip()
        if cleaned.lower() in _INVALID_MODEL_PLACEHOLDERS:
            return ""
        return cleaned

    def validate(self, attrs):
        if self.instance is None and not (attrs.get("api_key") or "").strip():
            raise serializers.ValidationError({"api_key": "API kalitini kiriting."})
        provider = attrs.get("provider", getattr(self.instance, "provider", "GEMINI"))
        base_url = (attrs.get("base_url", getattr(self.instance, "base_url", "")) or "").strip()
        if provider == "CUSTOM" and not base_url:
            raise serializers.ValidationError({"base_url": "Maxsus (Custom) AI uchun Base URL kiriting (masalan: https://api.deepinfra.com/v1/openai)."})
        return attrs

    def update(self, instance, validated_data):
        raw_key = validated_data.pop("api_key", None)
        if raw_key and raw_key.strip():
            instance.api_key = raw_key.strip()
            instance.cooldown_until = None
            instance.last_error = ""
        if "model_name" in validated_data and validated_data["model_name"] != instance.model_name:
            instance.cooldown_until = None
            instance.last_error = ""
        if "base_url" in validated_data and validated_data["base_url"] != instance.base_url:
            instance.cooldown_until = None
            instance.last_error = ""
        return super().update(instance, validated_data)


class AIProviderKeyViewSet(viewsets.ModelViewSet):
    """Super Admin paneli: cheksiz AI API kalitlarini ulash, teng taqsimlash va boshqarish."""

    queryset = AIProviderKey.objects.all()
    serializer_class = AIProviderKeySerializer
    permission_classes = [IsSuperAdmin]
    pagination_class = None  # Cheksiz kalitlar (10, 50, 200+) bitta ro'yxatda ko'rinadi

    @action(detail=False, methods=["get"])
    def providers(self, request):
        return Response(PROVIDER_CATALOG)

    @action(detail=False, methods=["get"])
    def summary(self, request):
        rows = list(AIProviderKey.objects.all())
        now = timezone.now()
        today = timezone.localdate()
        active = [r for r in rows if r.is_active]
        in_cooldown = [r for r in active if r.cooldown_until and r.cooldown_until > now]
        healthy = [
            r for r in active
            if (not r.cooldown_until or r.cooldown_until <= now)
            and (r.daily_limit == 0 or (r.today_requests if r.today_date == today else 0) < r.daily_limit)
        ]
        # Eng yuqori ustuvorlik (top priority) guruhidagi kalitlar teng bo'lishib ishlaydi
        min_prio = min((r.priority for r in healthy), default=1)
        equal_group = [r for r in healthy if r.priority == min_prio]
        return Response({
            "total": len(rows),
            "active": len(active),
            "healthy": len(healthy),
            "equal_pool_count": len(equal_group),
            "in_cooldown": len(in_cooldown),
            "today_requests": sum((r.today_requests if r.today_date == today else 0) for r in rows),
            "total_requests": sum(r.total_requests for r in rows),
            "env_fallback_count": len(_env_gemini_entries()),
        })

    @action(detail=False, methods=["post"], url_path="bulk-add")
    def bulk_add(self, request):
        """
        Bir vaqtda 10, 50 yoki 100 ta AI API kalitini qo'shish (har qatorda 1 ta kalit).
        Format: 'kalit' yoki 'Nom | kalit'. Provayder 'AUTO' bo'lsa prefiks bo'yicha avtomatik aniqlanadi.
        """
        raw_text = str(request.data.get("keys_text") or "")
        default_provider = str(request.data.get("provider") or "AUTO").upper()
        priority = max(1, min(99, int(request.data.get("priority") or 1)))
        daily_limit = max(0, int(request.data.get("daily_limit") or 0))
        model_name = str(request.data.get("model_name") or "").strip()
        if model_name.lower() in _INVALID_MODEL_PLACEHOLDERS:
            model_name = ""
        base_url = str(request.data.get("base_url") or "").strip()

        if default_provider == "CUSTOM" and not base_url:
            return Response({"detail": "Maxsus (Custom) AI uchun Base URL kiriting."}, status=400)

        existing = set(AIProviderKey.objects.values_list("api_key", flat=True))
        created_objs = []
        skipped_duplicates = 0
        seq_counter = AIProviderKey.objects.count() + 1

        for line in raw_text.splitlines():
            clean = line.strip()
            if not clean or clean.startswith("#"):
                continue
            custom_name = ""
            if "|" in clean:
                parts = clean.split("|", 1)
                custom_name = parts[0].strip()
                raw_key = parts[1].strip()
            else:
                raw_key = clean
            if len(raw_key) < 8:
                continue
            if raw_key in existing:
                skipped_duplicates += 1
                continue
            existing.add(raw_key)

            if default_provider == "AUTO":
                prov = detect_provider_from_key(raw_key, fallback="OPENAI")
            elif default_provider in PROVIDER_CATALOG:
                prov = default_provider
            else:
                prov = detect_provider_from_key(raw_key, fallback="GEMINI")

            prov_label = PROVIDER_CATALOG.get(prov, {}).get("label", prov)
            name = custom_name or f"{prov_label} #{seq_counter}"
            seq_counter += 1

            obj = AIProviderKey.objects.create(
                name=name[:120],
                provider=prov,
                api_key=raw_key[:500],
                model_name=model_name,
                base_url=base_url if prov == "CUSTOM" else "",
                priority=priority,
                daily_limit=daily_limit,
                is_active=True,
            )
            created_objs.append(obj)

        return Response({
            "created": len(created_objs),
            "skipped_duplicates": skipped_duplicates,
            "keys": self.get_serializer(created_objs, many=True).data,
        })

    @action(detail=False, methods=["post"], url_path="equalize")
    def equalize(self, request):
        """Barcha faol kalitlarni #1 ustuvorlikka o'tkazish va tanaffusdan chiqarish — hammasi teng ishlaydi!"""
        updated = AIProviderKey.objects.filter(is_active=True).update(
            priority=1,
            cooldown_until=None,
            last_error="",
        )
        return Response({
            "updated": updated,
            "message": f"{updated} ta faol AI kalit #1 ustuvorlikka o'tkazildi — endi hammasi teng bo'lishib ishlaydi!",
        })

    @action(detail=False, methods=["post"], url_path="test-all")
    def test_all(self, request):
        """Barcha faol AI kalitlarini parallel ravishda jonli tekshirish."""
        active_keys = list(AIProviderKey.objects.filter(is_active=True).order_by("priority", "id"))
        if not active_keys:
            return Response({"total": 0, "ok_count": 0, "fail_count": 0, "results": []})

        def _run_one(k):
            res = test_provider_key(k)
            return {
                "id": k.id,
                "name": k.name,
                "provider": k.provider,
                "ok": res["ok"],
                "latency_ms": res["latency_ms"],
                "message": res["message"],
            }

        with ThreadPoolExecutor(max_workers=min(8, len(active_keys))) as pool:
            results = list(pool.map(_run_one, active_keys))

        ok_count = sum(1 for r in results if r["ok"])
        return Response({
            "total": len(results),
            "ok_count": ok_count,
            "fail_count": len(results) - ok_count,
            "results": results,
        })

    @action(detail=True, methods=["post"])
    def test(self, request, pk=None):
        obj = self.get_object()
        res = test_provider_key(obj)
        obj.refresh_from_db()
        return Response({**res, "key": self.get_serializer(obj).data})

    @action(detail=True, methods=["post"], url_path="reset-cooldown")
    def reset_cooldown(self, request, pk=None):
        obj = self.get_object()
        obj.cooldown_until = None
        obj.last_error = ""
        obj.save(update_fields=["cooldown_until", "last_error", "updated_at"])
        return Response(self.get_serializer(obj).data)
