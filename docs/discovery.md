# Discovery note: NDR Rescue pilot

## Problem
About 18% of cash-on-delivery (COD) shipments fail on the first attempt. A 40-person desk in Gurugram calls customers from a spreadsheet and reaches about 35%, often after the shipment is already marked for return. Each return-to-origin (RTO) costs the brand ₹150 to ₹200.

## Users
| User | Needs |
|---|---|
| Customer | A quick fix in their own language, and a working STOP |
| NDR desk (lead: Fatima) | See every conversation and take over |
| Ops head (Ritu) | Rescue numbers and cost per rescued shipment |
| TMS engineer (Karan) | Rate limit respected, no duplicate writes |
| Brands | No unapproved promises |

## Today's process
1. The courier marks a delivery as failed (NDR).
2. A desk agent calls the customer from a spreadsheet.
3. If reached, the agent arranges a fix. Otherwise the shipment tends to go to RTO.

## Proposed flow
NDR (polling, plus webhook) → orchestrator → web chat → TMS write-back → ops console

| Reason (sandbox count) | Outcome |
|---|---|
| Not reachable (757) | New date and slot |
| Address issue (462) | Corrected address with landmark and checked pincode |
| Future delivery (270) | Date and slot within the allowed window |
| Refused (266, of which 130 "not ordered") | Re-attempt, or RTO after clear confirmation |
| COD not ready (245) | Switch to prepaid, or new date |

## Success metrics (4 weeks, pilot brands)
| Metric | Target |
|---|---|
| RTO rate | 31% to below 24% |
| Re-attempt success (delivered ÷ re-attempts scheduled) | Above 70% |
| Median time from NDR to resolution | Under 2 hours |
| Customers messaged within 30 minutes of failure | 100% of new, not opted-out NDRs |
| Cost per rescued shipment | ₹10 or less |

In the sandbox, "rescued" means a re-attempt, address fix or prepaid switch was written to the TMS. It does not prove delivery.

## Scope
- Web chat in English, Hinglish, Hindi and Tamil
- TMS client with retries, backoff, rate limiting, pagination and idempotency keys
- One reminder, then handover to the desk
- Ops console with filters, takeover, timeline and metrics
- PII masking and opt-out

## Non-scope
- Real WhatsApp Business integration
- Voice calls (bonus, only if core work is done)
- Refunds, discounts or free delivery
- Building payment collection (the TMS sends the link)

## Risks
| Risk | Mitigation |
|---|---|
| A write succeeds but the response is lost, causing a double booking | Store one Idempotency-Key per action and reuse it on every retry |
| Webhook drops events | Poll as the source of truth |
| 30 requests/minute is shared by polling and writes | One request queue, with customer writes first |
| Phone or address reaches a third-party LLM or logs | Mask before sending; parse address replies with our own code |
| Customer sends a wrong pincode | Check serviceability before writing |
| A genuine order is returned by mistake | Confirm once before RTO, without arguing |
| Abusive or off-topic messages | Close politely or steer back |

## Open questions and working assumptions
| Question | Assumption |
|---|---|
| Requested date is beyond 3 days or a Sunday? | Offer the nearest allowed dates |
| Language is missing? | Start in English, then follow the customer's reply |
| How long before the reminder, and before handover? | 1 hour each, configurable |
| Does STOP apply to one brand or all of Dellivery? | All of Dellivery |
| Is the 31% RTO baseline measured on the same pilot brands? | Yes; confirm before rollout |
