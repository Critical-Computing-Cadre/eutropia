# 33. A message has a kind, and its content beyond text comes from the study's files

**Status:** Accepted by Dominic, 2026-12-08.

## Context

Every message is text today: `messages.text`, and each seat's copy in `deliveries.text`. The next real study, "Is This True?", needs more:

- **an image message:** a screenshot made by the study, of a generic AI chat;
- **a link card:** a title, a short line, and a made-up outlet name;
- **a "forwarded" mark** on a message.

Reactions, quoted replies and forwarding (also wanted by that study and by Northstar) are all things done to a message. They're easier to build once it's settled what a message is.

In that study, images and cards are sent only by scripted members. Participants type text. No study planned so far has people upload pictures.

## Decision

- **A message has a `kind`:** `text`, `image` or `card`. A new column, `messages.kind`, defaults to `text` (an added column, as ADR 23 requires), so every message so far is a text message.
- **Text stays where it is.** `text` is still required: the message's words for a text message, the caption for an image (it may be empty), and the card's short line for a card. Withdrawal, the filter, the spell-check and the export keep working on `text` for every kind.
- **Anything beyond text is named content from the study's files, never uploaded.** A study lists its media in its files (`media/`), and a message refers to it by key: `content: { image: ai-answer-hi }`, or `content: { card: factcheck-1 }` for a card whose title, line, outlet and picture are in a file. The key is stored in a new column, `messages.content` (jsonb, null for text). `study import` copies the files and checks every key. The app is sent a URL for the image from the platform, never a path on the study's machine.
- **Marks on a message are a list, not more kinds.** "Forwarded" is a mark the sender's script sets (`marks: [forwarded]`), in the same jsonb. A mark changes how a message looks, not what it is, so a forwarded image is still an image.
- **Each seat's copy says what it was shown.** A delivery keeps `text` as now, and its copy of `kind` and `content`, so a mediator that changes a message for one seat (a translation, later) is recorded as it was seen. The export gets `kind`, `content` and `marks` beside the text, and an image opened to full size is an event with the message id.
- **Participants send text only for now.** The client protocol's `send` is unchanged. Only a scripted seat sends other kinds. Letting participants send images is a decision of its own (storage, moderation, consent), for when a study asks for it.
- **Reactions, quotes and forwarding are separate tables** that point at a message, not fields of it. Each comes with its own decision when it's built.

## Alternatives

- **A message as a list of parts** (text, image, card in any order), as some chat APIs do. More general, but no study needs a message with several parts, and every reader would have to handle every mix.
- **Images as links in the text,** turned into images by the app. The text would no longer be what the person saw, and the filter and spell-check would run on URLs.
- **One table per kind** (`image_messages`, `card_messages`). Ordering, delivery, holds and the export all work on `messages`, and would each need a join for every new kind.

## Consequences

- `map-task` and the other examples send only text, so their data and fixtures don't change.
- A scripted seat (the next piece of work for "Is This True?") can send any kind.
- The participant app draws each kind. The Messenger template later changes how they look, not what they are.

## As built (step 7a)

- **Images are stored in Postgres,** in a `media` table beside the version they belong to, and served at `/media/<version>/<key>`. That keeps one container, and a version's images can't change under it: the frozen definition keeps each image's checksum, and an import refuses bytes that don't match. Images are at most 2 MB, and PNG, JPEG or WebP.
- **An image's address needs no session.** An image tag can't send one, the version id is a random uuid, and the images are the study's own material, not anyone's data.
- **A card is written in the study** (`cards`, or a file each): a title, a line, a made-up site and one of the study's images.
- **The app is sent addresses and words, never keys:** an item's `content` has the image's address, the card's words and the marks.
- **The export** has `kind`, `image`, `card` and `marks` in `messages.csv` and `shown.csv`, and `image.opened` and `image.closed` events with the message's id.
