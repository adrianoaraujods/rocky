# Node files are JSON

Node documents use JSON as their serialization format. JSON is universally supported, easy to parse, and can be edited programmatically without special tooling.

Trade-off: JSON is verbose and not human-friendly for hand-editing (no comments, no trailing commas). The alternative was YAML or a custom format. JSON was chosen because Rocky's node files will mostly be edited by the app, not by hand. Users who want to hand-edit can use markdown cells instead.
