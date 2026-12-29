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

## Do this before an interview

1. Do all six drills until you can explain every answer without reading it.
2. Do "One slow part, no protections", then "The same slow part, protected". This pair is the best story in the project.
3. Copy one incident report and write its last part yourself: what would you change so it hurts less next time?
4. Change something small, such as the breaker's rest from 4 to 10 seconds, and see what happens to the recovery.
5. With the cluster running, try `kubectl -n shop get pods --watch` in one window and crash a copy in the other.

## What it costs

Nothing on Azure: the project does not use it. A Codespace has free hours each month, [120 core hours, or 180 with GitHub Pro](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces). This one uses 4 cores, so 120 core hours are about 30 real hours. Without a payment method GitHub stops you at the limit instead of charging. Stop the Codespace when you are done, at https://github.com/codespaces.

## Limits

- The shoppers and the load are pretend, and so is the "work" of building a page.
- There is one database. That is the shop's weak spot, and the last drill shows it.
- The control room has no sign-in. It is only reachable from your own machine. Never put it on the internet like this.
- Umbrellas reserved for a failed order go back on the shelf after two minutes, not at once.
- Incident reports live in your browser, and only cover what happened while the page was open.
- If you crash the same copy many times in a row, Kubernetes waits longer before each restart (10 seconds, then 20, then 40). That is on purpose, and called CrashLoopBackOff.

## Questions you may get in an interview

Try to answer each one before you read on.

**Why is slow worse than broken?** A broken service answers "no" at once, and the caller moves on. A slow one keeps the caller waiting. Each storefront copy works on 12 requests at once, so soon all 12 wait for the slow part and nobody is served, not even people who don't need it. That is a cascading failure.

**What does a circuit breaker add to a timeout?** With only a timeout, every request still wastes up to a second before it gives up. The breaker remembers that the service is in trouble and skips it, so pages are fast again and the broken service gets rest.

**When is a retry dangerous?** When doing something twice matters, such as charging a card, or when the other side is overloaded, since retries add more load. So only safe calls are retried here, once, and after a random pause so that callers don't all return together.

**How do you make sure nobody pays twice?** The browser makes the order number, and the database accepts one charge per number. A second request with the same number changes nothing. That is called idempotency. It matters most when the bank is slow: we give up waiting, but the charge still goes through later. The "double charges prevented" counter shows how often that happened.

**What if Orders crashes after the payment and before the mail?** The order itself remembers that its mail was not queued yet. After the restart, Orders finds it and queues it. The queue only forgets a mail once it is sent, so a crash of Mail loses nothing either. This is a form of the outbox pattern. If the queue itself is lost, Orders notices paid orders without a mail after four minutes and queues them again.

**Why isn't a timeout on a database query enough?** Stopping a query politely means asking the database to undo it, and a slow database is slow at that too. My 1 second timeout took 33 seconds until I dropped the connection instead. Postgres then undoes the work by itself.

**What is an error budget?** I promise that 99 of 100 visits work. The 1 that may fail is the budget. While there is some left, you can take risks. When it is spent, reliability comes first.

**Why do your alarms start with shoppers?** People should be woken for what users feel, not for a busy processor. A crashed copy that nobody noticed can wait until morning, so it is a ticket and not a page.

**What is the difference between readiness and liveness?** Not ready means "send me no shoppers for now". Not alive means "restart me". Mixing them up makes things worse: if a service counted as dead whenever the database is away, Kubernetes would restart healthy copies for nothing. That is also why a copy that starts while the database is away says "alive, but not ready".

**How does Kubernetes know when to add copies?** It measures the processor use of each storefront copy. Above the target of about 60% it adds up to 2 copies every 10 seconds, to 6 at most. It takes them away slowly, so that a second wave doesn't catch it out. Measuring takes a while, so the first half minute of a rush still hurts.

**What happens when a copy is taken away on purpose?** It gets a signal, says "not ready", finishes what it is doing and leaves. Losing a request is rare then. A crash is the opposite: everything in progress is gone.

**Why two copies of everything, and one database?** The services keep no data, so copies are easy. A database is hard to copy, because the copies must agree. The next step would be a managed database with a standby, such as Azure Database for PostgreSQL.

**How would this run on Azure?** The same chart fits Azure Kubernetes Service, with a managed database and Redis instead of the two containers. I kept it off Azure because the machines for a cluster cost money every hour.

**How do you know the drills tell the truth?** On every change, GitHub starts a fresh cluster, runs each drill for real, and checks the answer with numbers.
