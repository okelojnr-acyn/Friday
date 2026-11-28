"""Phone numbers in E.164 (+254712345678): SMS sends to them and imports
store them that way (moved here from integrations/africastalking.py)."""

import re

from .clock import business_tz

# The kernel keeps a business's time zone, not its country; `kernel preset`
# sets the zone from the country (kernel/cmd/kernel/preset.go).
DIAL_CODES = {
    "Africa/Nairobi": "254",
    "Africa/Kampala": "256",
    "Africa/Dar_es_Salaam": "255",
    "Africa/Kigali": "250",
    "Africa/Lagos": "234",
    "Africa/Accra": "233",
    "Africa/Johannesburg": "27",
    "Asia/Jakarta": "62",
}


def e164(raw: str, country: str = "254") -> str:
    """+254712345678 from 0712 345 678, 254712..., +254..., 00254... or
    712345678; "" when it isn't a phone number (wrong length, letters, a
    Kenyan number that isn't a mobile)."""
    s = re.sub(r"[\s().-]", "", raw or "")
    if s.startswith("00"):
        s = "+" + s[2:]
    if s.startswith("+"):
        d = s[1:]
    elif s.startswith("0"):
        d = country + s[1:]
    elif s.startswith(country):
        d = s
    else:
        d = country + s
    if not d.isdigit() or not 10 <= len(d) <= 15:
        return ""
    if d.startswith("254") and not re.fullmatch(r"254[17]\d{8}", d):
        return ""
    return "+" + d


async def org_dial_code(org_id: str) -> str:
    """The business's country calling code, from its time zone; Kenya's
    when the zone isn't one listed here."""
    return DIAL_CODES.get(str(await business_tz(org_id)), "254")
