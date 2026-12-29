// Guess first, then watch it happen. Each answer is checked against the real shop in tests/test_live.py.
export const DRILLS = [
  {
    id: "payment", title: "The bank stops answering", order: { do: "break", service: "payment", fault: "down" }, protected: true, seconds: 14,
    ask: "Payment is cut off. What happens to someone at the checkout?",
    choices: ["They get an error and leave", "Their order is accepted and charged later", "The whole shop stops"], answer: 1,
    why: "Orders writes the order down before it asks for money. When Payment doesn't answer, the order waits and is charged once Payment is back. The order number makes sure nobody pays twice.",
    learn: "Graceful degradation, idempotency",
  },
  {
    id: "cascade", title: "One slow part, no protections", order: { do: "break", service: "stock", fault: "slow" }, protected: false, seconds: 20,
    ask: "Stock gets slow, and all protections are off. Who is affected?",
    choices: ["Only people checking out", "Only people looking at stock numbers", "Everyone, even people filling a basket"], answer: 2,
    why: "Each copy of the storefront works on 12 requests at once. Without a timeout they all end up waiting for Stock, and there is no one left to serve the others. Slow is worse than broken.",
    learn: "Cascading failure, timeouts",
  },
  {
    id: "protected", title: "The same slow part, protected", order: { do: "break", service: "stock", fault: "slow" }, protected: true, seconds: 16,
    ask: "Stock gets slow again, but now protections are on. What do people browsing see?",
    choices: ["The products, without stock numbers", "An error page", "A page that takes 8 seconds"], answer: 0,
    why: "The storefront waits half a second at most. After a few failures its breaker opens and it stops asking Stock at all, so pages are fast again. Every few seconds it lets one call through to see if Stock is back.",
    learn: "Circuit breaker, fallback",
  },
  {
    id: "crash", title: "A copy crashes", order: { do: "crash", service: "web" }, protected: true, seconds: 12,
    ask: "One of the two storefront copies crashes. How many shoppers notice?",
    choices: ["About half, until someone restarts it", "A handful, for a second or two", "All of them"], answer: 1,
    why: "Requests inside the crashed copy are lost. Everyone after that goes to the other copy, and the crashed one is started again by itself. That is why you never run just one.",
    learn: "Redundancy, self-healing",
  },
  {
    id: "mail", title: "Nobody sends the mails", order: { do: "break", service: "mail", fault: "down" }, protected: true, seconds: 14,
    ask: "Mail is cut off. What happens to the confirmations?",
    choices: ["They are lost", "Checkouts fail until Mail is back", "They wait in line and go out later"], answer: 2,
    why: "Orders doesn't talk to Mail. It puts a note in the queue and moves on. When Mail is back it works through the line, and no shopper ever waited for it.",
    learn: "Queues, loose coupling",
  },
  {
    id: "database", title: "The part everything needs", order: { do: "break", service: "database", fault: "down" }, protected: true, seconds: 14,
    ask: "The database is cut off. What still works?",
    choices: ["Nothing at all", "Browsing and baskets, but no orders", "Everything, thanks to the protections"], answer: 1,
    why: "The storefront shows its saved product list, and baskets live in Redis. But an order that can't be written down can't be promised. This is the shop's single point of failure.",
    learn: "Single point of failure",
  },
];
