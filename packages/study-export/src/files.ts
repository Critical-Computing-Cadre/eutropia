import { type SQL, sql } from "drizzle-orm";

/** The worlds of studies that replace worlds, and which of them are complete, as SQL id lists. */
export interface WorldsComplete {
  judged: SQL;
  done: SQL;
}

/**
 * One file of the export: what it holds, its columns and what each means, and how it's read.
 * Times are written by the database, in UTC and ISO 8601 to the microsecond.
 */
export interface ExportFile {
  name: string;
  about: string;
  columns: [name: string, meaning: string][];
  /**
   * Rows for the launches given, with a key for every column. `flagged` is a SQL list of the
   * worlds where someone used up their tries on a check, found once for the whole export, and
   * `complete`, which worlds count as complete.
   */
  query(launches: SQL, flagged: SQL, complete: WorldsComplete): SQL;
}

const PEOPLE_OF = (launches: SQL) =>
  sql`select id from participants where launch_id in (${launches})`;
const WORLDS_OF = (launches: SQL) => sql`select id from worlds where launch_id in (${launches})`;

export const FILES: ExportFile[] = [
  {
    name: "people.csv",
    about:
      "Everyone who took part, one row each: the people who came by the study's link, and the AIs and scripted members that sat in seats. Someone who never got a seat has no world or seat.",
    columns: [
      ["participant_id", "This person's id. Every other file joins to it."],
      ["launch_id", "The launch they came by."],
      ["launch_code", "The code in that launch's link."],
      [
        "kind",
        "person; agent, for an AI in a seat; or scripted, for a scripted seat's member, who only posted the round's script and was presented as a person.",
      ],
      ["is_ai", "true for an AI in a seat, false for anyone else."],
      ["ai", "For an AI, which of the study's agents it was."],
      [
        "recruited_from",
        "Where they came from: prolific; link, a panel's link (ADR 40); or simulated, for a simulated player. Empty for an AI, a scripted member, someone who came by a seat's testing link, and everyone in a study with no recruit section.",
      ],
      [
        "recruit_id",
        "Their id from where they came from, as it was given: their Prolific ID, or the panel's id from the link. Empty when recruited_from is empty, and for a simulated player.",
      ],
      [
        "prolific_id",
        "Their Prolific ID, as Prolific gave it. Empty for anyone not from Prolific.",
      ],
      ["prolific_study_id", "Prolific's id for its study, from the link."],
      ["prolific_session_id", "Prolific's id for this person's go at it, from the link."],
      ["world_id", "The world they were matched into."],
      ["seat", "Their seat's key in the study's file."],
      ["cell", "The world's condition: its levels, joined by dots."],
      [
        "language",
        "The language the app's own words were in for them, as a tag such as en or hi-Latn. Empty for an AI.",
      ],
      ["entered_at", "When they first opened the link, in UTC."],
      [
        "ending",
        "How their part ended: finished, declined, no-partner, partner-left, left or dropped. Empty if it hasn't.",
      ],
      ["ended_at", "When it ended, in UTC."],
      [
        "withdrawn_at",
        "When everything they wrote was overwritten at their request, in UTC. Empty if it wasn't. For someone withdrawn, the words in every other file are empty (text) or null (answers, points and the like); that each thing existed, when, and its length stay.",
      ],
    ],
    query: (launches) => sql`
      select p.id as participant_id, p.launch_id, l.code as launch_code,
        case when p.agent is not null then 'agent' when p.scripted then 'scripted'
          else 'person' end as kind,
        (p.agent is not null) as is_ai, p.agent as ai,
        p.source as recruited_from, p.external_id as recruit_id,
        case when p.source = 'prolific' then p.external_id end as prolific_id,
        case when p.source = 'prolific' then p.external_study_id end as prolific_study_id,
        case when p.source = 'prolific' then p.external_session_id end as prolific_session_id,
        s.world_id, s.key as seat, w.cell_key as cell, p.language, to_char(p.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as entered_at,
        p.ending, to_char(p.ended_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as ended_at,
        to_char(p.withdrawn_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as withdrawn_at
      from participants p
      join launches l on l.id = p.launch_id
      left join seats s on s.id = p.seat_id
      left join worlds w on w.id = s.world_id
      where p.launch_id in (${launches})
      order by p.created_at, p.id`,
  },
  {
    name: "worlds.csv",
    about: "Every world: one running copy of the study, made when its seats were filled.",
    columns: [
      ["world_id", "The world's id."],
      ["launch_id", "The launch it was made in."],
      ["position", "Its place in the launch's order. With the launch's seed, it gives the cell."],
      ["cell", "Its condition: its levels, joined by dots."],
      ["levels", "The same, as JSON: each factor and its level."],
      ["created_at", "When it was made, in UTC."],
      [
        "replaces_world_id",
        "For a world made to take the place of an incomplete one, that world. It has the same cell, and no position.",
      ],
      [
        "replaced",
        "true if this world was found incomplete and a replacement was made ready for it, whether or not a new world has taken it yet.",
      ],
      [
        "complete",
        "true if every person's seat answered each stage the study's cell names as needed to count; false if not. Empty when the study doesn't replace worlds. Worked out from answers.csv as of the moment the export started.",
      ],
      [
        "check_flag",
        "true if someone in the pair used up their tries on a check without getting it right. Worked out as of the moment the export started: a pair still at a check then may be flagged in a later export.",
      ],
    ],
    query: (launches, flagged, complete) => sql`
      select w.id as world_id, w.launch_id, w.position, w.cell_key as cell, w.cell as levels,
        to_char(w.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
        w.replaces_world_id,
        exists (select 1 from replacements r where r.replaced_world_id = w.id) as replaced,
        case when w.id in (${complete.judged}) then coalesce(w.id in (${complete.done}), false) end as complete,
        coalesce(w.id in (${flagged}), false) as check_flag
      from worlds w where w.launch_id in (${launches})
      order by w.launch_id, w.position nulls last, w.created_at`,
  },
  {
    name: "messages.csv",
    about: "Every message, as its sender typed it. What each seat was shown is in shown.csv.",
    columns: [
      ["message_id", "The message's id."],
      ["world_id", "The world it was sent in."],
      ["from_seat", "The sender's seat."],
      ["from_participant_id", "The sender."],
      ["channel", "The channel's key in the study's file."],
      ["text", "What the sender typed. Empty if they withdrew (people.csv)."],
      ["chars", "How many characters it had, kept when its sender withdrew."],
      [
        "stage",
        "The stage it was sent in. Empty only for a message stored before this was recorded.",
      ],
      ["sent_at", "When the server took it, in UTC."],
      ["suggestion_id", "The set of suggested replies it began as one of, if it did."],
      [
        "suggestion_index",
        "Which reply of that set, counting from 0. Compare its text with the set's to see what was changed.",
      ],
      [
        "kind",
        "What the message is: text, image or card. For an image, text is its caption; for a card, its line.",
      ],
      ["image", "For an image, its key in the study's media."],
      ["card", "For a card, its key in the study's cards."],
      ["marks", "Marks on it, such as forwarded, joined by semicolons. Empty for none."],
      ["reply_to", "The message it quotes, for a reply. Empty if it quotes none."],
    ],
    query: (launches) => sql`
      select m.id as message_id, s.world_id, s.key as from_seat,
        (select p.id from participants p
          where p.seat_id = s.id and p.launch_id is not null limit 1) as from_participant_id,
        c.key as channel, m.text, coalesce(m.chars, char_length(m.text)) as chars, m.stage_key as stage, to_char(m.sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as sent_at, m.suggestion_id, m.suggestion_index,
        m.kind, m.content->>'image' as image, m.content->>'card' as card,
        array_to_string(array(select jsonb_array_elements_text(coalesce(m.content->'marks', '[]'::jsonb))), ';') as marks,
        m.reply_to
      from messages m
      join seats s on s.id = m.from_seat_id
      join channels c on c.id = m.channel_id
      where s.world_id in (${WORLDS_OF(launches)})
      order by m.sent_at, m.id`,
  },
  {
    name: "shown.csv",
    about:
      "What each seat was shown of each message, and when: one row for every seat in the world, the sender's own copy included.",
    columns: [
      ["delivery_id", "The id of this seat's copy."],
      ["message_id", "The message it's a copy of."],
      ["world_id", "The world."],
      ["to_seat", "The seat it was shown to."],
      ["text", "The words it was shown, which a mediator may have changed."],
      ["label", "The label shown under it, if the seat saw labels."],
      ["rule_at", "When the delay rule said it should arrive, in UTC."],
      ["deliver_at", "When it was due, which is later if it waited behind an earlier message."],
      ["released_at", "When the server released it to the seat, in UTC. Empty if it never was."],
      ["seq", "Its number in that seat's own sequence."],
      ["steps", "What happened to it on the way, as JSON: the delay, and any wait to keep order."],
      [
        "kind",
        "What this seat was shown it as: text, image or card. For an image, text is its caption; for a card, its line.",
      ],
      ["image", "For an image, its key in the study's media."],
      ["card", "For a card, its key in the study's cards."],
      ["marks", "Marks on it, such as forwarded, joined by semicolons. Empty for none."],
      [
        "read_at",
        "For a scripted member's copy of the person's message, with read ticks on: when the member read it, as the round's script set it, in UTC. The person's ticks turned read then. It can be after the round ended. Empty if never, and for every other copy.",
      ],
    ],
    query: (launches) => sql`
      select d.id as delivery_id, d.message_id, s.world_id, s.key as to_seat, d.text, d.label,
        to_char(d.rule_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as rule_at,
        to_char(d.deliver_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as deliver_at,
        to_char(d.released_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as released_at, d.seq, d.steps,
        d.kind, d.content->>'image' as image, d.content->>'card' as card,
        array_to_string(array(select jsonb_array_elements_text(coalesce(d.content->'marks', '[]'::jsonb))), ';') as marks,
        to_char(d.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as read_at
      from deliveries d join seats s on s.id = d.to_seat_id
      where s.world_id in (${WORLDS_OF(launches)})
      order by d.deliver_at, d.id`,
  },
  {
    name: "reactions.csv",
    about:
      "Every reaction, in order: a row each time a seat reacted to a message, changed its reaction, or took it back. A seat's reaction at any time is its latest row before then (ADR 39).",
    columns: [
      ["reaction_id", "The row's id."],
      ["message_id", "The message reacted to."],
      ["world_id", "The world."],
      ["seat", "The seat that reacted: the person's, or a scripted member's from its script."],
      ["emoji", "The emoji. Empty when the seat took its reaction back."],
      ["at", "When the server kept it, in UTC."],
    ],
    query: (launches) => sql`
      select r.id as reaction_id, r.message_id, s.world_id, s.key as seat, r.emoji,
        to_char(r.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from reactions r join seats s on s.id = r.seat_id
      where s.world_id in (${WORLDS_OF(launches)})
      order by r.at, r.id`,
  },
  {
    name: "forwards.csv",
    about:
      "Every time someone forwarded a message, and to which of the study's made-up chats. Nothing was sent anywhere. Opening the sheet and closing it without sending are events (forward.opened, forward.cancelled).",
    columns: [
      ["forward_id", "The row's id."],
      ["message_id", "The message forwarded."],
      ["world_id", "The world."],
      ["seat", "The seat that forwarded it."],
      ["chats", "The chats picked, by their keys in the study, joined by semicolons."],
      ["at", "When the server kept it, in UTC."],
    ],
    query: (launches) => sql`
      select f.id as forward_id, f.message_id, s.world_id, s.key as seat,
        array_to_string(array(select jsonb_array_elements_text(f.chats)), ';') as chats,
        to_char(f.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from forwards f join seats s on s.id = f.seat_id
      where s.world_id in (${WORLDS_OF(launches)})
      order by f.at, f.id`,
  },
  {
    name: "articles.csv",
    about:
      "Every time someone opened a card's article page: when it opened and closed, by the server's clock, and how far down it was read.",
    columns: [
      ["view_id", "The row's id."],
      ["message_id", "The card's message."],
      ["world_id", "The world."],
      ["seat", "The seat that opened it."],
      ["card", "The card's key in the study's cards."],
      ["opened_at", "When it opened, in UTC."],
      ["closed_at", "When it closed, in UTC. Empty if the person never came back from it."],
      [
        "furthest",
        "How far down the page they scrolled, from 0 (the top) to 1 (the end). Empty if it never closed.",
      ],
    ],
    query: (launches) => sql`
      select v.id as view_id, v.message_id, s.world_id, s.key as seat, v.card,
        to_char(v.opened_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as opened_at,
        to_char(v.closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as closed_at,
        v.furthest
      from article_views v join seats s on s.id = v.seat_id
      where s.world_id in (${WORLDS_OF(launches)})
      order by v.opened_at, v.id`,
  },
  {
    name: "answers.csv",
    about:
      "Every answer to a question, alone before the lobby or in a seat after it. A question left blank has no row.",
    columns: [
      ["answer_id", "The answer's id."],
      ["participant_id", "Who answered."],
      ["world_id", "Their world, for an answer given in a seat."],
      ["seat", "Their seat, for an answer given in a seat."],
      ["stage", "The stage's key in the study's file."],
      ["question", "The question's key in its file."],
      [
        "value",
        'The answer: a number for a scale or a number question, the option\'s key for a choice, the words for text, and for a split, JSON of each row\'s points, such as {"you":40,"partner":10}.',
      ],
      ["at", "When it was given, in UTC."],
    ],
    query: (launches) => sql`
      select a.id as answer_id,
        coalesce(a.participant_id, (select p.id from participants p
          where p.seat_id = a.seat_id and p.launch_id is not null limit 1)) as participant_id,
        s.world_id, s.key as seat, a.stage_key as stage, a.question_key as question,
        a.value, to_char(a.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from answers a left join seats s on s.id = a.seat_id
      where s.world_id in (${WORLDS_OF(launches)})
        or a.participant_id in (${PEOPLE_OF(launches)})
      order by a.at, a.id`,
  },
  {
    name: "held.csv",
    about:
      "Every answer kept for a partner to see at a later held stage, one row for each partner it was kept for. It has no words: the note or request is in answers.csv, under the same stage and question.",
    columns: [
      ["held_id", "The held item's id."],
      ["world_id", "The world."],
      ["from_seat", "The seat that wrote it."],
      ["to_seat", "The seat it was kept for."],
      ["stage", "The stage it was written in."],
      ["question", "The question's key. Join to answers.csv on the writer, stage and question."],
      ["round", "The round it was written about. Empty if it was written outside the rounds."],
      [
        "screen",
        "How the study's word list judged a note: flagged (shown to the partner anyway) or withheld (kept, never shown, and its writer isn't told). Empty if no list matched, or the item isn't a note.",
      ],
      ["matched", "The list's entries that matched, joined with |. Empty if none did."],
      ["at", "When it was kept, in UTC."],
    ],
    query: (launches) => sql`
      select h.id as held_id, h.world_id, f.key as from_seat, t.key as to_seat,
        h.stage_key as stage, h.question_key as question, h.round, h.screen,
        (select string_agg(m, '|' order by o) from jsonb_array_elements_text(coalesce(h.matched, '[]'::jsonb))
          with ordinality as x(m, o)) as matched,
        to_char(h.made_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from held_items h
      join seats f on f.id = h.from_seat_id
      join seats t on t.id = h.to_seat_id
      where h.world_id in (${WORLDS_OF(launches)})
      order by h.made_at, h.id`,
  },
  {
    name: "suggestions.csv",
    about: "Every set of suggested replies offered to a seat.",
    columns: [
      ["suggestion_id", "The set's id. messages.csv says which message used it."],
      ["world_id", "The world."],
      ["seat", "The seat it was offered to."],
      ["delivery_id", "The copy of the message it answered, in shown.csv."],
      [
        "source",
        "model, or list when the model was late, failed, or the study was at its spending limit.",
      ],
      ["items", "The replies, as JSON, in the order shown."],
      ["call_id", "The model call that made it, or was tried, in model_calls.csv."],
      ["at", "When it was made, in UTC."],
    ],
    query: (launches) => sql`
      select su.id as suggestion_id, s.world_id, s.key as seat, su.delivery_id, su.source,
        su.items, su.call_id, to_char(su.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from suggestions su join seats s on s.id = su.seat_id
      where s.world_id in (${WORLDS_OF(launches)})
      order by su.at, su.id`,
  },
  {
    name: "model_calls.csv",
    about:
      "Every call to a model: for suggestions, or for an AI's reply. What went in and came out holds people's words.",
    columns: [
      ["call_id", "The call's id."],
      ["purpose", "suggest or agent."],
      ["world_id", "The world."],
      ["seat", "The seat it was for."],
      ["provider", "anthropic, or openai for an OpenAI-style server."],
      ["model_asked", "The model the study named."],
      [
        "key_id",
        "Which API key the call was made with: sha256: and the first 12 hex digits of the key's hash. Hash a key to see if it's the one. Empty if no call was made.",
      ],
      ["endpoint", "The address of the API the call went to. Empty if no call was made."],
      [
        "model_answered",
        "The model that answered. It differs when the provider fell back to another.",
      ],
      ["settings", "The settings sent, as JSON."],
      [
        "status",
        "ok, late (past its time budget), failed, refused, or over-budget (not made: the study was at its limit).",
      ],
      ["reason", "Why, when it wasn't ok."],
      ["recorded_at", "When the call was recorded, just after it ended, in UTC."],
      ["ms", "How long it took, in milliseconds."],
      ["input_tokens", "Tokens sent, as the provider counted them."],
      ["output_tokens", "Tokens returned."],
      ["cache_read_tokens", "Tokens read from the provider's cache."],
      ["cache_write_tokens", "Tokens written to it."],
      [
        "cost_usd",
        "What it cost, in dollars, from the price table on the day. Empty when unknown.",
      ],
      ["input", "What was sent, as JSON: the instructions and the conversation."],
      ["output", "What came back, as JSON."],
    ],
    query: (launches) => sql`
      select mc.id as call_id, mc.purpose, mc.world_id, s.key as seat, mc.provider,
        mc.model_asked, mc.key_id, mc.endpoint, mc.model_answered, mc.settings, mc.status, mc.reason,
        to_char(mc.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as recorded_at, mc.ms, mc.input_tokens, mc.output_tokens,
        mc.cache_read_tokens, mc.cache_write_tokens, mc.cost_usd, mc.input, mc.output
      from model_calls mc left join seats s on s.id = mc.seat_id
      where mc.launch_id in (${launches})
      order by mc.started_at, mc.id`,
  },
  {
    name: "reports.csv",
    about: "Every problem someone reported, in their own words.",
    columns: [
      ["report_id", "The report's id."],
      ["participant_id", "Who reported it."],
      ["world_id", "Their world, if they had one."],
      ["seat", "Their seat, if they had one."],
      ["stage", "The stage they were on."],
      ["text", "What they wrote."],
      ["at", "When, in UTC."],
    ],
    query: (launches) => sql`
      select r.id as report_id, r.participant_id, r.world_id, s.key as seat,
        r.stage_key as stage, r.text, to_char(r.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from reports r left join seats s on s.id = r.seat_id
      where r.launch_id in (${launches})
      order by r.at, r.id`,
  },
  {
    name: "rounds.csv",
    about:
      "Every round of a task, one row each: who had which role, how it ended and how the drawing scored.",
    columns: [
      ["world_id", "The world."],
      ["stage", "The round's stage key in the study's file."],
      ["round", "Its number, counting from 1. The practice round is 0."],
      ["practice", "true for the practice round."],
      ["map", "Which map it used."],
      ["giver_seat", "The seat that gave directions."],
      ["follower_seat", "The seat that drew."],
      [
        "state",
        "The channel's state in that round: the key of the state the cell gave it. Empty when the channel has no states.",
      ],
      ["started_at", "When the round began, in UTC."],
      ["ended_at", "When it ended, in UTC. Empty if it hasn't."],
      ["end_reason", "finish (the follower pressed Finish), timer, or dropout. Empty if open."],
      ["duration_ms", "From start to end, in milliseconds. Empty if it hasn't ended."],
      ["reached", "true if the drawing reached the map's finish. Empty if not scored."],
      [
        "deviation_pct",
        "How far the drawn route strayed from the true one, as a percentage. Empty if not scored.",
      ],
    ],
    query: (launches) => sql`
      select r.world_id, r.stage_key as stage, r.number as round, r.practice, r.map,
        (select k from jsonb_each_text(r.roles) as e(k, v) where v = 'giver' limit 1) as giver_seat,
        (select k from jsonb_each_text(r.roles) as e(k, v) where v = 'follower' limit 1) as follower_seat,
        r.state,
        to_char(r.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as started_at, to_char(r.ended_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as ended_at,
        r.end_reason,
        (extract(epoch from (r.ended_at - r.started_at)) * 1000)::bigint as duration_ms,
        r.reached, r.deviation_pct
      from rounds r
      where r.world_id in (${WORLDS_OF(launches)})
      order by r.started_at, r.id`,
  },
  {
    name: "windows.csv",
    about:
      "Every question a scripted member asked the person, one row each: when its window to answer was open, and whether and how they answered. The words are in messages.csv.",
    columns: [
      ["window_id", "The window's id. Its events in events.csv carry it."],
      ["world_id", "The world."],
      ["seat", "The person's seat: the one asked."],
      ["stage", "The round's stage key."],
      ["line", "The line of the round's script that asked, counting from 0."],
      ["asked_by", "The question as posted, in messages.csv."],
      ["opened_at", "When the question arrived and the window opened, in UTC."],
      [
        "closes_at",
        "When the window closed: the question's time in the script plus the window's length, whatever the person did.",
      ],
      ["answered_at", "When the first answer was sent, in UTC. Empty if none came in time."],
      ["answer_ms", "From the window opening to the answer, in milliseconds. Empty if none."],
      ["how", "quick (a quick reply was tapped) or typed. Empty if not answered."],
      ["quick_key", "The quick reply tapped, by its key in the script. Empty if typed or none."],
      [
        "message_id",
        "The answer, in messages.csv. Later messages in the round are there too, as messages.",
      ],
      ["outcome", "answered or missed, once the window has closed. Empty if it's still open."],
    ],
    query: (launches) => sql`
      select w.id as window_id, w.world_id, s.key as seat, w.stage_key as stage, w.line,
        w.asked_by,
        to_char(w.opened_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as opened_at,
        to_char(w.closes_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as closes_at,
        to_char(w.answered_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as answered_at,
        (extract(epoch from (w.answered_at - w.opened_at)) * 1000)::bigint as answer_ms,
        w.how, w.quick_key, w.message_id, w.outcome
      from windows w join seats s on s.id = w.seat_id
      where w.world_id in (${WORLDS_OF(launches)})
      order by w.opened_at, w.id`,
  },
  {
    name: "strokes.csv",
    about:
      "Every line the follower drew, undo and clear included, in the order they were saved. Replay them to see the drawing.",
    columns: [
      ["stroke_id", "The stroke's number. Strokes are in this order."],
      ["world_id", "The world."],
      ["seat", "The seat that drew it."],
      ["stage", "The round's stage key."],
      ["kind", "line, undo (takes back the last line) or clear (removes every line)."],
      [
        "points",
        "For a line, JSON of its [x, y] points, as fractions of the map from the top left. Empty for undo and clear.",
      ],
      ["at", "When the server saved it, in UTC."],
    ],
    query: (launches) => sql`
      select st.id as stroke_id, st.world_id, s.key as seat, st.stage_key as stage, st.kind,
        case when jsonb_array_length(st.points) = 0 then '' else st.points::text end as points,
        to_char(st.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from strokes st join seats s on s.id = st.seat_id
      where st.world_id in (${WORLDS_OF(launches)})
      order by st.id`,
  },
  {
    name: "checks.csv",
    about:
      "Every try at a comprehension check, one row each: what was picked, and whether it was right.",
    columns: [
      ["world_id", "The world."],
      ["seat", "The seat that tried."],
      ["stage", "The check's stage key in the study's file."],
      ["try", "Which try it was, counting from 1."],
      ["option", "The option's key that was picked."],
      ["correct", "true if it was the right answer for the state."],
      ["state", "The channel's state the check was about, which decided the right answer."],
      ["at", "When the server took it, in UTC."],
    ],
    query: (launches) => sql`
      select s.world_id, s.key as seat, ct.stage_key as stage, ct.try, ct.option, ct.correct,
        ct.state, to_char(ct.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from check_tries ct join seats s on s.id = ct.seat_id
      where s.world_id in (${WORLDS_OF(launches)})
      order by ct.at, ct.id`,
  },
  {
    name: "mediations.csv",
    about:
      "What each mediator did to each message, one row per message and mediator: the spell-check's tries, and the filter's flags. The partner's text, as shown, is in shown.csv.",
    columns: [
      ["message_id", "The message, in messages.csv."],
      ["world_id", "The world."],
      ["seat", "The sender's seat."],
      ["stage", "The stage the message was sent in."],
      ["mediator", "The mediator's key in the study's file."],
      ["kind", "spell-check or filter."],
      [
        "status",
        "Spell-check: applied (the partner saw the correction), unchanged (nothing to correct), rejected (the correction failed a check), late (past its time), failed, over-budget (not tried: the study was at its limit), or pending (not settled yet). Filter: flagged or withheld.",
      ],
      ["proposed", "The spell-check's whole corrected text, whether or not it was shown."],
      [
        "checks",
        "The checks run on the correction, as JSON: each one's name and whether it passed.",
      ],
      ["matched", "The filter's matched entries, joined with |."],
      ["call_id", "The model call, in model_calls.csv."],
      ["ms", "From start to settled, in milliseconds. Empty while pending."],
      ["at", "When the mediator started, in UTC."],
    ],
    query: (launches) => sql`
      select md.message_id, s.world_id, s.key as seat, m.stage_key as stage, md.mediator,
        md.kind, md.status, md.proposed, md.checks, array_to_string(md.matched, '|') as matched,
        md.call_id,
        (extract(epoch from (md.done_at - md.started_at)) * 1000)::bigint as ms,
        to_char(md.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from mediations md
      join messages m on m.id = md.message_id
      join seats s on s.id = m.from_seat_id
      where s.world_id in (${WORLDS_OF(launches)})
      order by md.started_at, md.id`,
  },
  {
    name: "moves.csv",
    about:
      "Every time a seat was sent on early to a later stage, because its partner left or someone reported: one row each.",
    columns: [
      ["world_id", "The world."],
      ["seat", "The seat that was moved."],
      ["from", "The stage it was on."],
      ["to", "The stage it was sent to."],
      [
        "because",
        "partner-left (its partner dropped or left) or reported (someone reported a problem in a chat). Both people see the same notice after a report, so nothing tells the partner they were reported. After a partner leaves or declines, the one who stays sees a different notice (partner-left).",
      ],
      ["skipped", "The stages passed over between the two, joined with |."],
      ["at", "When, in UTC."],
    ],
    query: (launches) => sql`
      select e.world_id, s.key as seat, e.payload ->> 'from' as "from", e.payload ->> 'to' as "to",
        e.payload ->> 'because' as because,
        (select string_agg(k, '|' order by o) from jsonb_array_elements_text(e.payload -> 'skipped')
          with ordinality as x(k, o)) as skipped,
        to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from events e left join seats s on s.id = e.seat_id
      where e.type = 'seat.moved' and e.world_id in (${WORLDS_OF(launches)})
      order by e.id`,
  },
  {
    name: "ledger.csv",
    about:
      "What each person is owed as a bonus, in cents, one row for each reason: for a study that pays bonuses, written once both people in a pair finished the whole study. Which payment covers it is in payments.csv.",
    columns: [
      ["ledger_id", "The row's id."],
      ["participant_id", "Who is owed it."],
      ["world_id", "Their world."],
      [
        "reason",
        "What it's for: the question, then the stage it was answered in, such as money:judge-2.",
      ],
      ["cents", "How much, in cents. A row of 0 is still written."],
      ["draw_id", "The draw that decided whose split counts, in draws.csv."],
      [
        "payment_id",
        "The payment that covers it, in payments.csv. Empty if none does yet, or the last one failed and it waits to be tried again.",
      ],
      ["at", "When it was written, in UTC."],
    ],
    query: (launches) => sql`
      select g.id as ledger_id, g.participant_id, g.world_id, g.reason, g.amount_cents as cents,
        g.draw_id, g.payment_id, to_char(g.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from ledger g
      where g.launch_id in (${launches})
      order by g.at, g.id`,
  },
  {
    name: "draws.csv",
    about:
      "For each world and stage that pays a bonus, the seat whose split of the money counts, drawn once at random among the seats that answered, and never drawn again.",
    columns: [
      ["draw_id", "The draw's id. ledger.csv joins to it."],
      ["world_id", "The world."],
      ["stage", "The stage's key, such as judge-2."],
      ["seat", "The drawn seat's key in the study's file. Its split is what's paid."],
      ["at", "When it was drawn, in UTC."],
    ],
    query: (launches) => sql`
      select d.id as draw_id, d.world_id, d.stage_key as stage, s.key as seat, to_char(d.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from draws d join seats s on s.id = d.seat_id
      where d.world_id in (${WORLDS_OF(launches)})
      order by d.at, d.id`,
  },
  {
    name: "payments.csv",
    about:
      "Every try at paying a world's bonus through Prolific: one bonus for the pair, with a line for each person. Prolific's token is never in it.",
    columns: [
      ["payment_id", "The payment's id. ledger.csv says which rows it covers."],
      ["world_id", "The world."],
      ["prolific_bonus_id", "Prolific's id for the bonus. Empty if Prolific never set it up."],
      ["cents", "What the people are paid in all, in cents."],
      [
        "total_cents",
        "What Prolific charged, in cents, with its fees. This is what counts against the study's cap. Empty if Prolific never set it up.",
      ],
      [
        "status",
        "set-up (Prolific has it, unpaid), paying (being paid now), paid, refused (it would have passed the study's cap), failed (it wasn't paid; its rows are tried again later) or uncertain (it may have been paid, and a person must check on Prolific and settle it).",
      ],
      ["problem", "Why, for one that wasn't paid or is uncertain."],
      ["created_at", "When it was made, in UTC."],
      ["paying_at", "When the server asked Prolific to pay it, in UTC."],
      ["paid_at", "When it was paid, or settled as paid, in UTC."],
      ["failed_at", "When it failed, was refused, or was settled as not paid, in UTC."],
      ["settled_by", "Who settled an uncertain payment by hand. Empty for one nobody settled."],
    ],
    query: (launches) => sql`
      select p.id as payment_id, p.world_id, p.prolific_bonus_id, p.amount_cents as cents,
        p.total_cents, p.status, p.problem,
        to_char(p.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
        to_char(p.paying_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as paying_at,
        to_char(p.paid_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as paid_at,
        to_char(p.failed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as failed_at,
        p.settled_by
      from payments p
      where p.launch_id in (${launches})
      order by p.created_at, p.id`,
  },
  {
    name: "events.csv",
    about:
      "The event log: everything that happened, in order. Words are never in it; they're in the other files.",
    columns: [
      ["event_id", "Its number. Events are in this order."],
      ["at", "When, by the database's clock, in UTC."],
      ["type", "What happened. The event types below say what each means."],
      ["world_id", "The world, if it was about one."],
      ["seat", "The seat, if it was about one."],
      ["participant_id", "The person, if it was about one."],
      ["payload", "The details, as JSON."],
    ],
    query: (launches) => sql`
      select e.id as event_id, to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at, e.type, e.world_id, s.key as seat, e.participant_id,
        e.payload
      from events e left join seats s on s.id = e.seat_id
      where e.world_id in (${WORLDS_OF(launches)})
        or e.participant_id in (${PEOPLE_OF(launches)})
        or (e.type in ('study.launched', 'study.stopped', 'entry.refused', 'payments.paused',
            'payments.resumed')
          and (e.payload ->> 'launchId')::uuid in (${launches}))
      order by e.id`,
  },
];
