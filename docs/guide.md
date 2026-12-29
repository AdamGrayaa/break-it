# How the control room works

## The path of one order

1. A shopper presses Pay. Their browser gives the order a number, and the **storefront** passes it to **Orders**.
2. Orders asks **Stock** to reserve the umbrellas.
3. Orders writes the order in the **database** as "waiting".
4. Orders asks **Payment** to charge the card. If that works, the order becomes "paid".
5. A moment later Orders puts a note in the **queue**, and **Mail** sends the confirmation.

If step 4 fails, the shopper still gets a yes. The order stays "waiting", and Orders tries again every second until the bank answers.

## The four protections

| Protection | In plain words | In the code |
| --- | --- | --- |
| Timeout | Don't wait longer than a second for anyone | `guard` in `shop/service.py` |
| Retry | Try once more, but only where doing it twice is harmless, and after a random pause | same place |
| Circuit breaker | When half of the calls fail, stop calling for 4 seconds, then try one | `shop/breaker.py` |
| Stand-in | Show the last product list, let the browser keep the basket, promise to charge later | `shop/web.py`, `shop/orders.py` |

The Protections switch turns all four off. Timeouts then become 30 seconds, a common library default.

## How breaking works

Every service listens on two doors. Port 8080 is for the shop. Port 9000 is for operators: numbers, health, and orders to misbehave. On Kubernetes, a network rule lets only the control room and Prometheus reach port 9000. With Docker alone there is no such rule, but the port is not open to the outside.

- **Crash a copy**: the program ends on the spot. Whoever runs it has to bring it back.
- **Cut off**: every call is refused.
- **Slow down**: every answer takes 8 seconds longer.
- **Make it fail**: half of the answers are errors.

The database and Redis are not touched. All traffic to them passes through Toxiproxy, a small proxy that can cut or slow it. So the data is never harmed.

The control room writes down how things *should* be and repeats it to every copy each second. A copy that has just started learns it at once. Kubernetes works the same way: you describe the wanted state, and it keeps correcting. A fault you forget is fixed after 3 minutes.

## Where things are

| File | Its job |
| --- | --- |
| `shop/service.py` | What all services share: two doors, numbers, faults, protections |
| `shop/web.py`, `catalog.py`, `basket.py`, `stock.py`, `orders.py`, `payment.py`, `mail.py` | One service each |
| `shop/shoppers.py` | The pretend customers |
| `control/room.py` | Breaks things and sends the live picture to the screen |
| `control/queries.py` | The questions to Prometheus |
| `control/web/` | The screen. `scene.js` is the machine, `sim.js` is the demo shop |
| `chart/` | Everything on Kubernetes, as a Helm chart |
| `chart/files/rules.yml` | When to raise an alarm |
| `up.sh` | Starts it all on a cluster |

A good order to read them in: `web.py`, `orders.py`, `breaker.py`, `service.py`, `room.py`, then `chart/templates/services.yaml`.

## What it costs

Nothing on Azure: the project does not use it. A Codespace has free hours each month, [120 core hours, or 180 with GitHub Pro](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces). This one uses 4 cores, so 120 core hours are about 30 real hours. Without a payment method GitHub stops you at the limit instead of charging. Stop the Codespace when you are done, at https://github.com/codespaces.

## Limits

- The shoppers and the load are pretend, and so is the "work" of building a page.
- There is one database. That is the shop's weak spot, and the last drill shows it.
- The control room has no sign-in. It is only reachable from your own machine. Never put it on the internet like this.
- Umbrellas reserved for a failed order go back on the shelf after two minutes, not at once.
- Incident reports live in your browser, and only cover what happened while the page was open.
- If you crash the same copy many times in a row, Kubernetes waits longer before each restart (10 seconds, then 20, then 40). That is on purpose, and called CrashLoopBackOff.
