"""Pure pilot boundary; no database, credentials or network access."""
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

LOCAL = ZoneInfo("America/Sao_Paulo")


def activation(value):
    if not isinstance(value, datetime) or value.utcoffset() is None:
        raise ValueError("activation_requires_timezone")
    return value.astimezone(LOCAL)


def eligible_order(order, previous, activated_at):
    """Ignore historical orders, but preserve revisions of accepted sales.
    Missing timestamps stay unresolved; never guess the moment of a sale.
    """
    start = activation(activated_at)
    if previous is not None:
        return "evaluate"
    day, clock = order.get("DATA_VENDA"), order.get("HORA_VENDA")
    if type(day) is not date or not isinstance(clock, time) or clock.tzinfo is not None:
        return "review"
    sold_at = datetime.combine(day, clock, tzinfo=LOCAL)
    return "ignore" if sold_at < start else "evaluate"


def scan_window(activated_at, today, completed_end=None):
    start = activation(activated_at).date()
    if type(today) is not date or today < start:
        raise ValueError("pilot_not_started")
    if completed_end is None:
        return start, min(today, start + timedelta(days=1))
    if type(completed_end) is not date or not start <= completed_end <= today:
        raise ValueError("invalid_completed_window")
    return max(start, completed_end - timedelta(days=1)), min(today, completed_end + timedelta(days=1))
