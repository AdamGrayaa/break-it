"""The questions the control room asks Prometheus every second, in Prometheus' own language."""

W = "[5s]"

QUERIES = {
    "requests": f"sum by (service, result) (rate(shop_requests_total{W}))",
    "service_p95": f"histogram_quantile(0.95, sum by (service, le) (rate(shop_request_seconds_bucket{W})))",
    "calls": f"sum by (service, to, result) (rate(shop_calls_total{W}))",
    "open": "max by (service, to) (shop_breaker_open)",
    "visits": f"sum by (kind, result) (rate(shop_visits_total{W}))",
    "visit_p95": f"histogram_quantile(0.95, sum by (le) (rate(shop_visit_seconds_bucket{W})))",
    "budget": 'sum by (result) (increase(shop_visits_total[10m]))',
    "failed_total": 'sum(shop_visits_total{result="failed"})',
    "paid": 'sum(increase(shop_orders_total{status="paid"}[10m]))',
    "waiting": "max(shop_orders_waiting)",
    "mails": "max(shop_mails_waiting)",
    "repeats": "sum(increase(shop_repeat_charges_blocked_total[10m]))",
}


def number(value):
    """Prometheus answers in text, and says NaN when there was nothing to measure."""
    value = float(value)
    return value if value == value and abs(value) != float("inf") else 0.0


def by(rows, *labels):
    """{('web', 'ok'): 3.2} from Prometheus' list of results."""
    return {tuple(row["metric"].get(label, "") for label in labels): number(row["value"][1]) for row in rows}


def one(rows):
    return number(rows[0]["value"][1]) if rows else 0.0


def picture(answers):
    """Turn the answers into what the screen draws."""
    services, links, visits = {}, {}, {}
    for (service, result), rate in by(answers["requests"], "service", "result").items():
        entry = services.setdefault(service, {"rate": 0.0, "bad": 0.0, "p95": 0.0})
        entry["rate"] += rate
        entry["bad"] += rate if result != "ok" else 0
    for (service,), seconds in by(answers["service_p95"], "service").items():
        services.setdefault(service, {"rate": 0.0, "bad": 0.0, "p95": 0.0})["p95"] = seconds
    for (service, to, result), rate in by(answers["calls"], "service", "to", "result").items():
        link = links.setdefault(f"{service}>{to}", {"rate": 0.0, "bad": 0.0, "skipped": 0.0, "open": False})
        link["rate"] += rate
        if result == "skipped":
            link["skipped"] += rate
        elif result != "ok":
            link["bad"] += rate
    for (service, to), is_open in by(answers["open"], "service", "to").items():
        if f"{service}>{to}" in links:
            links[f"{service}>{to}"]["open"] = is_open > 0
    for (kind, result), rate in by(answers["visits"], "kind", "result").items():
        visits.setdefault(kind, {"ok": 0.0, "stand_in": 0.0, "failed": 0.0})[result] = rate
    budget = by(answers["budget"], "result")
    total = sum(budget.values())
    return {
        "services": services, "links": links, "visits": visits,
        "wait": one(answers["visit_p95"]),
        "failed_total": one(answers["failed_total"]),
        "budget": {"visits": total, "failed": budget.get(("failed",), 0.0)},
        "orders": {name: round(one(answers[name])) for name in ("paid", "waiting", "mails", "repeats")},
    }
