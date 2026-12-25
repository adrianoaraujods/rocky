# Coding standards

Judgement calls no lint rule or test makes for you. Each comes from bugs that kept
coming back in Rocky. If the code and a rule here disagree, say so instead of quietly
following either.

## Waiting

**Never act on state read before an `await`.** Read it again, then dispatch, save or
show. Tabs, the open vault, the note's text and the plugin list all change during a
wait, and a newer request may have replaced yours. The `catch` and `finally` are
after the wait too: they must not cancel or clear what a newer request set up. In
Rust, the same goes for anything read before a lock was released.

## Unsaved work

**Never let go of an edit before its save has succeeded.** Closing, switching, moving
or reloading a tab settles its save first, and a refused save keeps the tab and its
text.

**Never write over a file that changed since it was read.** Merge the edit into the
newer text. Every way of changing a file has to reach the tabs that show it, link
rewrites after a rename included: a tab left with old text saves it back.

## Failures

**Never drop a failure.** Each action the user takes ends in its result or in a
message saying what failed and why. A discarded promise (`void open(…)`) handles its
own rejection. The message goes away once the cause does, by a retry or an undo, and
only then.

## Files the user owns

**Never change what the user did not edit.** Opening a file and saving one edit keeps
everything else as it was: separators, line endings, number formats, comments, links,
and whatever Rocky cannot show. Carry what you cannot represent through to the save. If
that is impossible, tell the user before the first save.

Prove it with a test that opens a file, makes one edit, saves, and compares the rest.

## Two Markdown parsers

**Never change how Markdown is read on one side only.** `crates/rocky-core` decides
what is a link, heading or block for the index and renames; `packages/app` decides what
the preview draws. Add the case to `crates/rocky-core/tests/support/*.json`, which both
test suites run. `markdown-links-agree.test.ts` compares them on made-up notes.

## Changing this file

A rule needs at least two real bugs behind it. What a lint rule or a test can check
goes there instead, and the rule is deleted from here.
