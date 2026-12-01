# Ask AI

`ask ai` sends a prompt to a language model and gives back its answer: as text, as a typed and validated model (`-> Model`), as a list, or as one of a fixed set of options. The same line works with Claude, OpenAI, Gemini and Ollama. It has no dependencies; requests are made with `fetch`.

## Syntax

```text
ask ai PROMPT [-> MODEL | -> list of MODEL | as TYPE | as one of LIST] [using PROVIDER] [with system SYSTEM] [with tools Service.action, ...]
```

`ask ai` is an expression, usually on the right of `let` or `return`. The options can come in any order after the prompt.

```cluub
model Contact
  name: text, required
  email: email

service Assistant
  action examples(note: text, report: text, t: text)
    let summary = ask ai "Summarize in one sentence: {note}"
    let contact = ask ai "Extract the contact from: {note}" -> Contact
    let people = ask ai "Extract every contact from: {note}" -> list of Contact
    let tags = ask ai "List 3 tags for: {note}" as list of text
    let kind = ask ai "Bug or feature? {report}" as one of ["bug", "feature"]
    let french = ask ai "Translate to French: {t}" using "openai" with system "You are a translator"
    return summary
```

| Part | Value | Effect |
|---|---|---|
| prompt | any expression (converted to text) | The user message. Triple-quoted text is convenient for long prompts. |
| `-> MODEL` | a model or `list of` a model | **Typed AI**: the result is a validated model (or list of models); bad replies are retried. |
| `as TYPE` | a type: `text`, `number`, `bool`, a model, `list of T` | Ask for JSON and parse it into that type. |
| `as one of LIST` | a list expression | The answer is exactly one entry of the list. |
| `using SPEC` | text: `"provider"` or `"provider:model"` | Choose the provider (and model) for this call. |
| `with system TEXT` | any expression | System prompt (instructions that frame the request). |
| `with tools A.b, ...` | actions of services this declaration `uses` | The AI may call these actions before answering ([Tools](#tools-with-tools)). |

The prompt and each option value are read as an arithmetic-level expression, so `ask ai "Hi " + name` works; wrap comparisons in parentheses.

## Where it is allowed

`ask ai` runs on the server so API keys never reach the browser.

| Declaration | Allowed |
|---|---|
| `service`, `api` | yes |
| `test` | yes, with the fake AI |
| `page`, `component`, `layout` | no: error **E204** `AI can only be called from a service, not from the UI.` |

Pages call an api, which calls a service that asks the AI.

## Plain text answers

Without `as`, the result is the model's reply text. For Claude, all text blocks of the reply are joined. There is no retry for plain answers.

```cluub
service Summaries
  action summarize(article: text) -> text
    let prompt = """
      Summarize this article in three bullet points.
      Article:
      {article}
      """
    return ask ai prompt with system "You write short, factual summaries."
```

## Typed AI: `-> Model`

`ask ai "..." -> Model` reads like an action's return type: the AI becomes a function that returns a `Model`. Cluub:

1. tells the model the exact JSON shape, field by field, with each field's rules (`required`, `one of`, `min`, `max`);
2. parses the reply and builds the model, so **every model rule is checked**;
3. if the reply is not JSON or breaks a rule, asks again with the previous reply and the exact error, **up to 2 retries** (3 tries in all);
4. returns the model, or fails with `The AI did not return a valid Contact after 3 tries: <reason>.`

```cluub
model Ticket
  title: text, required, max 80
  priority: text, one of ["low", "normal", "high"]
  tags: list of text = []

service Triage
  action classify(email: text) -> Ticket
    return ask ai "Turn this support email into a ticket: {email}" -> Ticket
  action split(email: text) -> list of Ticket
    return ask ai "One ticket per problem in: {email}" -> list of Ticket
```

The compiler checks the target, so mistakes are caught before the app runs:

| Code | When | Example |
|---|---|---|
| **E118** | `->` names something that is not a model (a typo, or a built-in type such as `text`) | `ask ai "x" -> Contakt` → *`-> Contakt`: "Contakt" is not a model.* (hint: *Did you mean "Contact"?*) |
| **E119** | more than one result form on one call | `ask ai "x" as one of ["a"] -> Contact` |

`-> Model` and `as Model` behave the same at runtime; `->` is the typed form and only accepts models. Use `as` for plain values such as `as number` or `as list of text`.

## Streaming: `stream ai`

`stream ai PROMPT [using SPEC] [with system TEXT] [then ACTION[(args)]]` asks the same way as `ask ai`, but the reply arrives in pieces as the model writes it. Return it from a service and an api, and fill page state with `stream ... into`:

```cluub
service ChatService
  action reply(question: text) -> text
    return stream ai "Answer briefly: {question}" with system "You are a helpful assistant"

api ChatApi at "/api/chat"
  uses ChatService
  post reply at "/" with question: text
    return ChatService.reply(question)

page Chat at "/chat"
  uses ChatApi
  state question = ""
  state answer = ""
  action ask()
    stream ChatApi.reply(question) into answer
  view
    input question, placeholder "Ask anything"
    button "Ask" on click ask
    text "{answer}"
```

* **Server.** An api route that returns a `stream ai` value answers with `Content-Type: text/plain` and the header `x-cluub-stream: 1`, writing each piece as it arrives. Nothing is sent to the provider until the stream is read. An error before the first piece becomes a normal JSON error response; an error later ends the reply early and is logged.
* **Page.** `stream ChatApi.reply(question) into answer` empties `answer`, then appends each piece and redraws. It only works in a page, into a `state` (**E201**, **E110**). It also accepts an api that returns plain JSON, which arrives as one piece.
* **Providers.** Claude, OpenAI, Gemini and Ollama streams are all supported, with the same keys and provider rules as `ask ai`.
* **Plain text only.** `stream ai` takes no `as`, `->` or `with tools`; use `ask ai` for typed answers.
* **Saving the reply: `then`.** `then saveTurn(question)` runs an action of the same service once the last piece has been sent, passing your arguments and then the full reply. A reply that fails or is cut off part-way is not saved, so a conversation never keeps half an answer. The action runs as the same signed-in user. It must take one parameter more than you pass (**E108**), and `then` only works in a service (**E201**).

```cluub
service ChatService
  uses Messages
  action reply(question: text) -> text
    return stream ai "Answer: {question}" then saveTurn(question)
  action saveTurn(question: text, reply: text)
    Messages.add(Message(role: "user", content: question))
    Messages.add(Message(role: "assistant", content: reply))
```
* **Tests.** Calling the api directly (`ChatApi.reply("hi")`) or with `request` gives the whole text. The fake AI and recorded replies are replayed word by word, so `stream ... into` runs in page tests too; recording saves the full reply.

## Tools: `with tools`

`with tools` lets the AI call your service actions to look things up or act, then answer:

```cluub
model Order
  item: text, required
  status: text = "open"

store Orders holds Order

service OrderService
  uses Orders
  action find(id: text) -> Order
    about "Look up one order by its id"
    return Orders.get(id)
  action cancel(id: text) -> Order
    about "Cancel an order"
    return Orders.update(id, {status: "cancelled"})

service SupportBot
  uses OrderService
  action handle(message: text) -> text
    return ask ai "Help the customer: {message}" with tools OrderService.find, OrderService.cancel
```

* **Permissioned.** Only the listed actions are available, and only actions of services the declaration `uses`. Anything else is a compile error: **E122** for a store, client or unknown name, **E106** for a service missing from `uses`, **E107** for an unknown action.
* **Typed.** Cluub describes each tool to the AI with its parameters and its `about` line. Arguments the AI sends are checked against the parameter types before the action runs; a bad call is reported back to the AI (`It failed: Missing required value "id"`) so it can correct itself. Service rules (`require`, `fail`) apply as usual.
* **The loop.** Each turn the AI replies with JSON, either `{"tool": "OrderService.find", "args": {"id": "1"}}` or `{"answer": ...}`. Cluub runs the tool, adds the result to the conversation and asks again, for up to **6 steps**, then fails with `The AI did not finish within 6 steps.` The protocol is plain JSON, so it works the same with Claude, OpenAI, Gemini and Ollama, and with [recorded replies](#recorded-replies-deterministic-ai-tests).
* **Typed answers.** Combine with `-> Model` to get a validated model as the final answer. `as one of` can't be combined with tools (**E119**).
* **Tests.** The fake AI calls no tools and returns its usual fake answer. Record real replies to test the tool flow deterministically.

Give the AI only the actions it needs. An action that changes data (such as `cancel`) runs with the same rights as your service, so keep checks such as "does this order belong to this user" inside the action.

## Structured answers: `as Type`

With `as Type`, Cluub appends an instruction to the prompt and parses the reply as JSON:

```text
<your prompt>

Reply with only <description>. No explanation, no markdown.
```

| Type | Description sent to the model | How the reply is used |
|---|---|---|
| a model | `a JSON object with exactly these fields { "name": string (required), "tags": array of strings, "tier": string (one of "free", "pro") }` | Built into the model and **validated** (all rules apply). |
| `list of Model` | `a JSON array of a JSON object with exactly these fields {...}` | Each item built and validated. |
| `list of text` (or other) | `a JSON array of a JSON string` | Parsed; items are not validated. |
| `number` | `a JSON number` | Parsed JSON; must be a number. |
| `bool` | `true or false` | Parsed JSON, not checked. |
| `text` | `a JSON string` | Parsed JSON. The reply must be quoted JSON text. |
| other types | `JSON` | Parsed JSON. |

Parsing steps:

1. Trim the reply and remove a surrounding Markdown fence (```` ```json ... ``` ````).
2. `JSON.parse` the rest.
3. Build the result: models are created (and validated); a list result is mapped item by item.

### Retries

If parsing or validation fails, Cluub asks again (up to 2 retries), adding the previous reply and `It was rejected: <reason>. Reply again with corrected JSON only.` to the prompt. After three failed tries the call fails with:

```text
The AI did not return a valid Contact after 3 tries: <reason>.
```

For a list, the reason names the item: `item 2: email must be a valid email address`.

```cluub
model Ticket
  title: text, required, max 80
  priority: text, one of ["low", "normal", "high"]
  tags: list of text = []

service Triage
  action classify(email: text) -> Ticket
    return ask ai "Turn this support email into a ticket: {email}" -> Ticket
```

If the model answers with `"priority": "urgent"`, the first try fails with `priority must be one of: low, normal, high`, the second try includes that message, and a valid reply returns a `Ticket`.

## Choices: `as one of [...]`

Cluub appends `Answer with exactly one of these options and nothing else: a, b, c` to the prompt, then matches the reply:

1. **Exact match**: the trimmed reply, with `.`, `"` and `'` removed, equals an option, ignoring case.
2. **Loose match**: otherwise, the first option (in list order) that appears anywhere in the reply, ignoring case.
3. Otherwise the call fails: `The AI answered "<first 80 characters>", which is not one of: bug, feature.`

The result is always the option as written in your list, converted to text (so `as one of [1, 2]` returns `"1"` or `"2"`). There is no retry.

Because loose matching takes the first option found, put options that contain other options first (`["not urgent", "urgent"]`, not the reverse).

## Whose key is used

The app setting `aiKeys` decides whose key pays for each call (details in [Your own AI keys](/guide/ai-keys)):

| `aiKeys` | Key used for an `ask ai` call |
|---|---|
| `"server"` (default) | Your key from the environment or `.env`, chosen as described below. End-user keys are ignored. |
| `"user"` | The end user's own key, sent by the browser with their request. Without one the call fails with **401** `ai_key_required`: "This feature uses your own AI key. Add your key in the app, then try again." Your key is never used. |
| `"either"` | The end user's key when the request carries one, otherwise your key. |

With an end-user key, the provider is the one the user picked (Claude, OpenAI or Gemini); a `using "provider:model"` on the line contributes its model only when it names that same provider. Developers manage their own keys with [`cluub ai`](/reference/cli#cluub-ai).

## Choosing a provider

For each call, the provider spec is the first of:

1. `using "..."` on the call,
2. the `CLUUB_AI` environment variable (so each machine or deployment can switch provider without changing code),
3. the `ai` setting in the `app` declaration (`ai "claude"` or `ai "claude:claude-sonnet-5-5"`),
4. the first provider whose key is set, checked in order: Claude (`ANTHROPIC_API_KEY`), OpenAI (`OPENAI_API_KEY`), Gemini (`GEMINI_API_KEY`),
5. `ollama`.

A spec is `provider` or `provider:model`; everything after the first `:` is the model name. Provider names ignore case; `anthropic` means `claude` and `google` means `gemini`.

```cluub
app SupportDesk
  ai "claude"
  port 3000
```

### Choosing a model

The model is the first of:

1. the model in the spec (`"openai:gpt-4.1"`),
2. the app's `aiModel` setting, when the provider is the one named by the app's `ai` setting,
3. the `CLUUB_<PROVIDER>_MODEL` environment variable (`CLUUB_CLAUDE_MODEL`, `CLUUB_OPENAI_MODEL`, `CLUUB_GEMINI_MODEL`, `CLUUB_OLLAMA_MODEL`),
4. the default below.

| Provider | Key variable | Default model | Endpoint |
|---|---|---|---|
| `claude` | `ANTHROPIC_API_KEY` | `claude-opus-5-5` | `https://api.anthropic.com/v1/messages` |
| `openai` | `OPENAI_API_KEY` | `gpt-4.1-mini` | `https://api.openai.com/v1/chat/completions` |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-flash` | Gemini `generateContent` (v1beta) |
| `ollama` | none | `llama3.2` | `OLLAMA_HOST` (default `http://localhost:11434`) + `/api/chat` |

Keys are read from the environment and the project's `.env` file. A key written in code is a compile error (**E401**). Claude requests use `max_tokens` 16000.

### A fast model for simple questions: `aiFast`

```cluub
app SupportDesk
  ai "claude"
  aiFast "claude:claude-haiku-5-5"
```

With `aiFast` set, simple questions go to that cheaper, faster model: `as one of [...]`, `as bool` and `as number`, unless the line has its own `using`. Any `ask ai` or `stream ai` can ask for it with `using "fast"`. Everything else uses the default model. Without `aiFast`, `using "fast"` means the default.

### Caching repeated questions: `aiCache`

```cluub
app FaqBot
  aiCache "1 hour"
```

With `aiCache`, an `ask ai` with the same prompt and system text to the same model, within that time, gets the earlier answer from memory instead of a new request (`seconds`, `minutes`, `hours` or `days`). Typed answers are cached after they passed validation. Not cached: `stream ai`, calls `with tools` (they can change data), and calls paid with an end user's own key (one user's paid answer is never given to another). The cache holds the last 1000 answers per server process and starts empty after a restart and in every test. Cached answers still count toward `aiLimit` and `aiBudget`.

### Independent calls run at the same time

Consecutive `let` lines that each `ask ai` (without tools), where no line uses an earlier line's result, are sent at the same time:

```cluub
service Brief
  action make(topic: text) -> text
    let facts = ask ai "Three facts about {topic}"
    let risks = ask ai "Three risks of {topic}"
    let summary = ask ai "Summarize: {facts} {risks}"
    return summary
```

`facts` and `risks` are asked together; `summary` waits for both because it uses them. If one of the parallel calls fails, the error of the first failing line (in line order) is the one reported, as it would be one after another.

### Request timeout

Each request times out after **120 seconds**. A timeout is reported like a network failure: `Could not reach claude: <reason>`.

## Fake AI in tests

`cluub test` never calls a real model (unless you run `cluub test --record-ai`). Every `ask ai` without a [recorded reply](#recorded-replies-deterministic-ai-tests) returns a predictable value instead, whatever keys are configured:

| Call | Fake result |
|---|---|
| plain | `AI reply to: <first 60 characters of the prompt>` |
| `as one of [...]` | the first option |
| `as Model` | a sample model: the first `one of` entry, `"Sample <field>"` for text (padded or cut to fit `min`/`max`), `user@example.com`, `https://example.com`, `2026-01-31`, the `min` (or 1) for numbers, `true`, for lists, `min` sample items (at least one if the field is `required`, otherwise none), a sample for nested models |
| `as list of Model` | a list with one sample model |
| `as list of T` (not a model) | `[]` |
| `as number` | `0` |
| any other `as` | `""` |

```cluub
service Classifier
  action kind(report: text) -> text
    return ask ai "Bug or feature? {report}" as one of ["bug", "feature"]

test "classification uses the first option in tests"
  expect Classifier.kind("It crashes") is "bug"
```

### Recorded replies: deterministic AI tests

The fake AI tests your logic. To test against **real** answers without paying for them on every run, record them once:

```bash
cluub test --record-ai
```

This runs the tests with the real provider (your key from `.env`) and saves every prompt and reply in `tests/ai-replies.json`. From then on, plain `cluub test` **replays** those replies: no network, no key, the same result every time. Replays go through the same parsing, validation and retries as live replies, so a recorded bad reply still exercises your error handling.

```json
{
  "replies": [
    { "prompt": "Bug or feature? It crashes\n\nAnswer with exactly one of these options and nothing else: bug, feature", "reply": "bug" }
  ]
}
```

* A reply is matched by its exact prompt (the full text Cluub sends, including the added instruction) and `with system` text. Prompts without a recording get the fake AI.
* Commit the file so CI replays the same answers. Edit a `reply` by hand to test an edge case, such as a reply that breaks a model rule.
* Recording again replaces replies with the same prompt and keeps the others. Recordings never contain keys.

## AI errors

Every failure is an `AIError`: HTTP status **502**, code `ai`. In a page the message appears as a toast; in code you can `try` / `catch` it. The messages below reach the browser under `cluub dev`; under `cluub start` an api answers `The AI service is not available right now. Please try again.` and the full message goes to the server log (see [Runtime errors](/reference/runtime-errors#development-vs-production-messages)). `catch` in a service always sees the full message.

| Message | Cause |
|---|---|
| `Unknown AI provider "x". Use one of: claude, openai, gemini, ollama.` | Bad provider in `using`, `ai` or `CLUUB_AI`. |
| `No API key for openai. Run "cluub ai set openai" (or add OPENAI_API_KEY=... to .env). Never put keys in code.` | The chosen provider needs a key that is not set. |
| ``Could not reach Ollama at http://localhost:11434. Start it with `ollama serve`, or set CLUUB_AI=claude in .env.`` | Ollama request failed. The address is `OLLAMA_HOST` when set. |
| `Could not reach openai: <reason>` | Network failure or timeout for a hosted provider. |
| `openai returned 401: <detail>. Check that your API key is correct.` | Rejected key. |
| `openai returned 429: <detail>. You hit a rate limit; wait a moment and try again.` | Rate limit. |
| `openai returned <status>: <detail>.` | Any other error status. |
| `Claude declined this request: <explanation>` (or `Claude declined this request.`) | Claude refused. |
| `The AI answered "...", which is not one of: a, b.` | `as one of` could not match. |
| `The AI did not return a valid Contact after 3 tries: <reason>.` | `-> Model` or `as Type` failed three times. |

```cluub
service SafeSummaries
  action summarize(text: text) -> text
    try
      return ask ai "Summarize: {text}"
    catch problem
      log problem.message
      return "Summary unavailable"
```

## Edge cases & limits

* `as text` expects a JSON string (with quotes). Leave out `as` to get plain text.
* `as bool` is parsed but not type-checked; `as list of text` items are not checked either. Use `-> Model` when the shape matters.
* A spec is split at the first `:` only, so model names that contain colons work: `using "ollama:llama3.2:3b"` uses the model `llama3.2:3b`.
* No conversation history: each `ask ai` is one request and one reply (plus one per tool step with `with tools`). For a reply in pieces, use [`stream ai`](#streaming-stream-ai).
* There is no per-call temperature or token setting.

## See also

* [AI guide](/guide/ai)
* [Types](/reference/types)
* [Runtime errors](/reference/runtime-errors)
* [Service reference](/reference/service)
