"""Third-party integration adapters, one small interface per category
(payments, chat, email, calendar, wallet, market data) so
an app calls `PaymentProvider.charge` without caring whether the org
connected Stripe or Paystack underneath. See INTEGRATIONS.md for the full
provider list, what each one does in Friday, and exactly what each
provider's stored `config` dict needs to contain.

`get_integration_config` is the one function every adapter's call site
needs: it fetches an org's stored config for one provider from the
kernel's credential store, returning `{}` if the org hasn't connected
that provider (callers treat that as "feature not available for this
org"). When the kernel can't be reached it raises
`IntegrationConfigUnavailable` instead (a 503 "try again"), so a blip
never reads as "not connected"; best-effort callers catch it.
"""

from .acyn_wallet import AcynWalletProvider
from .africastalking import AfricasTalkingProvider
from .base import (
    CalendarProvider,
    ChatProvider,
    EmailProvider,
    MarketDataProvider,
    PaymentProvider,
    SmsProvider,
    WalletProvider,
)
from .coingecko import CoinGeckoProvider, MarketDataUnavailable
from .config import IntegrationConfigUnavailable, get_integration_config
from .flow import FlowError, FlowProvider
from .fridayhost_sms import FridayHostSmsProvider
from .google_calendar import GoogleCalendarProvider
from .paystack import PaystackProvider
from .pesapal import PesapalProvider
from .resend import ResendProvider
from .slack import SlackProvider
from .stripe import StripeProvider
from .talksasa import TalkSasaProvider

__all__ = [
    "AcynWalletProvider",
    "AfricasTalkingProvider",
    "CalendarProvider",
    "ChatProvider",
    "CoinGeckoProvider",
    "EmailProvider",
    "FridayHostSmsProvider",
    "FlowError",
    "FlowProvider",
    "GoogleCalendarProvider",
    "MarketDataProvider",
    "MarketDataUnavailable",
    "PaymentProvider",
    "PaystackProvider",
    "PesapalProvider",
    "ResendProvider",
    "SlackProvider",
    "SmsProvider",
    "StripeProvider",
    "TalkSasaProvider",
    "WalletProvider",
    "IntegrationConfigUnavailable",
    "get_integration_config",
]
