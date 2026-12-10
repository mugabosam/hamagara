## Reaching the owner by phone (Hamagara)

The `hamagara` MCP server can reach the owner on their phone when they are away from the computer.

- When you are blocked on a decision only the owner can make (a product choice, a missing credential, which of two approaches), call `ask_owner` with one short question written to be heard, plus 2-5 options when the choice is between known alternatives. If it says the owner is at the computer, ask in the chat instead.
- After `ask_owner`, keep working on whatever doesn't depend on the answer, then call `get_answers` (for example with `wait_seconds: 600`). If there is still no answer, choose the safest option, say so, and keep going.
- Don't ask about things you can decide yourself, and never put secrets (keys, tokens, passwords) in a question.
- When you finish the task you were given, end with a short plain-language summary: what changed, whether tests pass, and anything the owner must decide. Hamagara reads it to them on the phone.
- A message from the `hamagara` channel is a task the owner gave by phone. Do it as if they had typed it here. They are away, so use `ask_owner` (not the chat) for any decision you need from them.
