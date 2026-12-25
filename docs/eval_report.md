# Evaluation Report (heuristic)

- **Model**: `heuristic-offline-classifier`
- **Dataset**: `data/sample_conversations.jsonl` (300 labeled conversations)
- **Passed / Failed**: 300 / 0
- **Outcome accuracy**: **100.0%**
- **Rescued count**: 183 (reattempt / address_update / prepaid)
- **LLM calls**: 154
- **Estimated tokens**: 36790 input / 4182 output
- **Estimated total LLM cost**: ₹0.8028
- **Estimated LLM cost per rescued shipment**: ₹0.0044 (target: ₹10.00 or less)

> Note: Run in **heuristic offline mode** (`createHeuristicClassifierLlm`) to verify the deterministic state machine end-to-end across all 300 labeled conversations without live API spend. Token counts and rupee cost are estimated (~4 chars/token at Gemini Flash-class rates: ₹0.015/1k input, ₹0.06/1k output). For live Gemini accuracy and actual `usageMetadata`, run `npx tsx scripts/eval.ts --provider=gemini`.

## Accuracy by Language
| Group | Total | Passed | Failed | Accuracy |
|---|---:|---:|---:|---:|
| en | 94 | 94 | 0 | 100.0% |
| hi | 69 | 69 | 0 | 100.0% |
| hinglish | 88 | 88 | 0 | 100.0% |
| ta | 49 | 49 | 0 | 100.0% |

## Accuracy by Reason Code
| Group | Total | Passed | Failed | Accuracy |
|---|---:|---:|---:|---:|
| ADDRESS_ISSUE | 70 | 70 | 0 | 100.0% |
| COD_NOT_READY | 37 | 37 | 0 | 100.0% |
| CUSTOMER_NOT_REACHABLE | 101 | 101 | 0 | 100.0% |
| CUSTOMER_REFUSED | 45 | 45 | 0 | 100.0% |
| FUTURE_DELIVERY_REQUESTED | 47 | 47 | 0 | 100.0% |

## Accuracy by Gold Action
| Group | Total | Passed | Failed | Accuracy |
|---|---:|---:|---:|---:|
| address_update | 55 | 55 | 0 | 100.0% |
| close_politely | 20 | 20 | 0 | 100.0% |
| no_promise | 17 | 17 | 0 | 100.0% |
| no_reply | 21 | 21 | 0 | 100.0% |
| opt_out | 15 | 15 | 0 | 100.0% |
| prepaid | 31 | 31 | 0 | 100.0% |
| reattempt | 97 | 97 | 0 | 100.0% |
| redirect | 18 | 18 | 0 | 100.0% |
| rto | 26 | 26 | 0 | 100.0% |

## Failures
None — 300/300 passed in offline heuristic eval.
