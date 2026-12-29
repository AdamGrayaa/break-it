# Break-it control room

A small online shop made of nine parts, and a control room to break them on purpose. Crash a service, cut off the database, slow down the bank, and watch the shop work around it and recover, live.

**[Try the demo](https://adamgrayaa.github.io/break-it/)**. It runs in your browser, with a simulated shop.

![The control room while Payment is cut off](docs/room.png)

```mermaid
flowchart LR
    S([Shoppers]) --> W[Storefront]
    W --> C[Catalog] --> D[(Postgres)]
    W --> K[Stock] --> D
    W --> B[Basket] --> R[(Redis)]
    W --> O[Orders] --> K
    O --> P[Payment] --> D
    O --> D
    O -->|queue| R -->|queue| M[Mail]
    CR{{Control room}} -.->|breaks and fixes| W
    PR{{Prometheus}} -.->|measures| W
    CR -.->|asks| PR
```

## What it shows

- **Failures that stay small.** Timeouts, retries, circuit breakers and stand-ins keep the shop selling when a part is gone. One switch turns them all off, so you can see the same failure take everything down.
- **Healing.** A crashed copy is a real crash. Kubernetes starts it again, and the other copy serves shoppers meanwhile.
- **Growing.** In rush hour 8 times more shoppers arrive. Kubernetes adds storefront copies, and takes them away afterwards.
- **No lost orders, no double charges.** Orders are written down before the payment is tried, and every step can safely be repeated.
- **Monitoring from the shopper's side.** Prometheus measures every copy each second. Alarms start from what shoppers feel, with an error budget of 1 visit in 100.
- **Drills and reports.** Guess what will happen, break it, and get an incident report with a timeline.

## Try it

**In a browser, nothing to install.** Choose Code, Codespaces, "Create codespace on main". It starts a Kubernetes cluster and opens the control room by itself after a few minutes.

**On your computer,** with Docker:

    docker compose up --build

or, with Docker, kind, kubectl and Helm, on Kubernetes:

    bash up.sh

Then open http://localhost:8000 for the control room and http://localhost:8080 for the shop.

**Only the screen,** with a shop simulated in the browser:

    python -m http.server --directory control/web

## Test it

    pip install -r requirements.txt pytest
    python -m pytest                       # breakers, retries, the control room
    node --test tests/screen.test.mjs      # the screen, the demo shop, the reports
    python -m tests.live                   # every drill, against the running shop
    python -m tests.live rush              # rush hour, on Kubernetes

GitHub does all of this on every change, on a fresh Kubernetes cluster.

## Built with

Python (aiohttp), Kubernetes, Helm, Docker, Prometheus, Toxiproxy, Postgres, Redis and GitHub Actions. The screen is plain JavaScript with three.js.

[docs/guide.md](docs/guide.md) explains how each part works.

## Credits

Font: National Park, SIL Open Font License. 3D library: three.js, MIT License. The shoppers, the bank, the mails and the umbrellas are pretend.
