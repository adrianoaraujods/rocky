# Template scripts

A template can have a script that works out values for it. The script is a program next to the template, with its name: `Meeting.mjs`, `Meeting.py` or `Meeting.sh` for `Meeting.md`. It can be in any language, runs only in the desktop app, and can do whatever you can on that device: Rocky shows it to you before it first runs, and again when it changes.

Turn on the **Template scripts** plugin in the vault's settings. The program that runs each extension is set there too, for each device: `node` for `.js` and `.mjs` at first; add `python3` for `.py` or `bash` for `.sh`.

## What it gets and gives

On its standard input it gets one line of JSON about the new file, or the note that the template is inserted in:

```json
{ "title": "Plan", "folder": "Work", "path": "Work/Plan.md", "type": "markdown", "today": "2026-12-24", "now": "2026-12-24T14:30:05" }
```

It prints one JSON object, whose keys are then names for the template's marks. With the examples below, a template can have `{{ people }}` in its text and `tags: "{{ tags }}"` in its properties.

A script fails when it ends with an error, prints anything else or runs for more than 30 seconds, not counting the time it waits for your answers. Then nothing is made, and Rocky shows what the script wrote to standard error.

## Ask the user and read notes

While the script runs, it can call a small HTTP API of Rocky's. Two environment variables tell where: `ROCKY_API_URL`, such as `http://127.0.0.1:41873`, and `ROCKY_API_KEY`, which each request needs as the header `Authorization: Bearer <key>`. Both are new for each run and stop working when the script ends. Keep the key out of files and out of the arguments of commands, which other users of the computer can see.

This script asks who is coming to a meeting. In Node, as `Meeting.mjs`:

```js
const call = (path, body) =>
  fetch(process.env.ROCKY_API_URL + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${process.env.ROCKY_API_KEY}` },
    body: body && JSON.stringify(body),
  }).then((response) => response.json())

const { answer } = await call("/ask", { question: "Who is coming?" })
const people = answer.split(",").map((name) => name.trim())
console.log(JSON.stringify({ people, tags: ["meeting", ...people] }))
```

In Python, as `Meeting.py`:

```python
import json
import os
from urllib.request import Request, urlopen


def call(path, body=None):
    request = Request(
        os.environ["ROCKY_API_URL"] + path,
        data=json.dumps(body).encode() if body else None,
        headers={"Authorization": f"Bearer {os.environ['ROCKY_API_KEY']}"},
    )
    with urlopen(request) as response:
        return json.load(response)


answer = call("/ask", {"question": "Who is coming?"})["answer"]
people = [name.strip() for name in answer.split(",")]
print(json.dumps({"people": people, "tags": ["meeting", *people]}))
```

In Bash, as `Meeting.sh`, with `curl` and `jq` installed:

```bash
set -euo pipefail

# The key goes through a file descriptor, not in the arguments of curl.
call() {
  curl --silent --show-error --fail-with-body "$ROCKY_API_URL$1" "${@:2}" \
    --header @<(printf 'Authorization: Bearer %s' "$ROCKY_API_KEY")
}

answer=$(call /ask --data '{"question": "Who is coming?"}' | jq --raw-output .answer)
jq --null-input --arg answer "$answer" '
  [$answer | split(",")[] | gsub("^\\s+|\\s+$"; "")] as $people
  | { people: $people, tags: (["meeting"] + $people) }'
```

| Request | Answer |
| --- | --- |
| `POST /ask` with `{ "question": "…", "default": "…", "options": ["…"] }` | `{ "answer": "…" }` |
| `GET /notes` | `{ "notes": [{ "path", "name", "title", "tags" }] }` |
| `GET /note?path=Work/Plan.md` | `{ "text": "…" }` |
| `GET /properties?path=Work/Plan.md` | `{ "properties": { … } }` |

- `/ask` answers when you do, however long that takes. `default` is the answer that is there to begin with, and with `options` you choose one of them; both can be left out. Questions asked at once are shown one after the other. If you cancel a question, the script is stopped and nothing is made.
- `/notes` has the notes that quick open has. `title` is the `title` property, or else the file's name.
- Notes are read as they are saved, by their path in the vault. Encode it for a URL, with `encodeURIComponent` in JavaScript or `urllib.parse.quote` in Python. What the vault ignores and what is in `.rocky/` can't be read.
- The API only reads. A request it refuses gets a status of 400 or more, and `{ "error": "…" }` with the reason.
- Web pages can't use it.
