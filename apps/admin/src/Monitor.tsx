import { useEffect, useState } from "react";
import {
  exportUrl,
  type LaunchSummary,
  launches,
  type Monitor,
  monitorOf,
  SignedOut,
} from "./api.ts";

/** How often the page looks again. */
const REFRESH_MS = 5000;

const ENDINGS: [key: string, name: string][] = [
  ["finished", "finished"],
  ["declined", "declined"],
  ["no-partner", "no partner"],
  ["partner-left", "partner left"],
  ["left", "left"],
  ["dropped", "dropped"],
];

const time = (at: string) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function MonitorPage({ onSignedOut }: { onSignedOut: () => void }) {
  const [all, setAll] = useState<LaunchSummary[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [now, setNow] = useState<Monitor | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    launches()
      .then((found) => {
        setAll(found.launches);
        setChosen((before) => before ?? found.launches[0]?.id ?? null);
      })
      .catch((error: unknown) =>
        error instanceof SignedOut ? onSignedOut() : setProblem(String(error)),
      );
  }, [onSignedOut]);

  useEffect(() => {
    if (!chosen) return;
    let stopped = false;
    const look = () =>
      monitorOf(chosen)
        .then((found) => {
          if (stopped) return;
          setNow(found);
          setProblem(null);
        })
        .catch((error: unknown) => {
          if (error instanceof SignedOut) onSignedOut();
          else if (!stopped) setProblem("The server couldn't be reached. Trying again…");
        });
    look();
    const every = setInterval(look, REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(every);
    };
  }, [chosen, onSignedOut]);

  if (all === null) return <main>Loading…</main>;
  if (all.length === 0) {
    return (
      <main>
        <p>
          Your teams haven't launched a study yet. Launch one with <code>pnpm study launch</code>.
        </p>
      </main>
    );
  }
  const link = now ? `${location.origin}/?study=${now.launch.code}` : "";
  const spent = now?.spending;

  return (
    <main>
      {all.length > 1 && (
        <label className="pick">
          Launch{" "}
          <select
            data-testid="launch-select"
            value={chosen ?? ""}
            onChange={(event) => setChosen(event.target.value)}
          >
            {all.map((launch) => (
              <option key={launch.id} value={launch.id}>
                {launch.study}, launch {launch.number} {launch.open ? "(open)" : "(stopped)"}
              </option>
            ))}
          </select>
        </label>
      )}
      {problem && (
        <p className="problem" role="status">
          {problem}
        </p>
      )}
      {now && (
        <>
          <section className="top">
            <div>
              <h1 data-testid="launch-title">
                {now.launch.title}{" "}
                <small>
                  ({now.launch.study}) · launch {now.launch.number}
                </small>
              </h1>
              <p>
                <span className={now.launch.open ? "open" : "stopped"}>
                  {now.launch.open ? "Open" : "Stopped"}
                </span>{" "}
                <code data-testid="launch-link">{link}</code>
              </p>
            </div>
            {(now.role === "owner" || now.role === "editor") && (
              <a
                className="button"
                data-testid="export-button"
                href={exportUrl(now.launch.id)}
                download
              >
                Download export
              </a>
            )}
          </section>

          <section className="counts">
            <Count label="Starting" value={now.counts.starting} id="count-starting" />
            <Count label="In the lobby" value={now.counts.lobby} id="count-lobby" />
            <Count label="In worlds" value={now.counts.inWorlds} id="count-in-worlds" />
            <Count label="Done" value={now.counts.done} id="count-done" />
            <Count label="AI partners" value={now.counts.ais} id="count-ais" />
          </section>

          <p className="endings">
            Endings:{" "}
            {ENDINGS.map(([key, name], index) => (
              <span key={key}>
                {index > 0 && " · "}
                {name} <strong data-testid={`ending-${key}`}>{now.endings[key] ?? 0}</strong>
              </span>
            ))}
          </p>
          {spent && spent.limitUsd !== null && (
            <p>
              Spending on models: ${spent.spentUsd.toFixed(2)} of ${spent.limitUsd.toFixed(2)}
            </p>
          )}

          <h2>Worlds</h2>
          {now.worlds.length === 0 ? (
            <p className="quiet">None yet.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Cell</th>
                  <th>Flagged</th>
                  <th>Seats</th>
                </tr>
              </thead>
              <tbody>
                {now.worlds.map((world) => (
                  <tr key={world.id} data-testid="world-row">
                    <td data-testid="world-place">
                      {world.replaces !== null
                        ? `replaces #${world.replaces + 1}`
                        : (world.position ?? "–")}
                      {world.replaced && <span className="quiet"> · replaced</span>}
                    </td>
                    <td>{world.cell}</td>
                    <td data-testid="world-flagged">{world.flagged ? "Failed a check" : "–"}</td>
                    <td>
                      {world.seats.map((seat) => (
                        <span key={seat.key} className="seat">
                          <strong>{seat.key}</strong>{" "}
                          {seat.ai ? "AI" : (seat.prolificId ?? "someone")}:{" "}
                          {seat.ending ??
                            (seat.away ? `${seat.stage ?? "–"}, away` : (seat.stage ?? "–"))}
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h2>Problems reported</h2>
          {now.reports.length === 0 ? (
            <p className="quiet">None.</p>
          ) : (
            <ul className="reports">
              {now.reports.map((report) => (
                <li key={`${report.at}-${report.prolificId}`}>
                  <span className="quiet">
                    {time(report.at)} · {report.prolificId ?? "someone"}
                    {report.stage
                      ? ` (${report.stage}${report.seat ? `, seat ${report.seat}` : ""})`
                      : ""}
                  </span>{" "}
                  {report.text.trim() === "" ? "(no words)" : report.text}
                </li>
              ))}
            </ul>
          )}

          <h2>Spell-check</h2>
          {now.spellCheck.length === 0 ? (
            <p className="quiet">None.</p>
          ) : (
            <table data-testid="spell-check">
              <thead>
                <tr>
                  <th>State</th>
                  <th>Applied</th>
                  <th>Unchanged</th>
                  <th>Rejected</th>
                  <th>Late</th>
                  <th>Failed</th>
                  <th>Over budget</th>
                  <th>Late, failed or rejected</th>
                </tr>
              </thead>
              <tbody>
                {now.spellCheck.map((row) => (
                  <tr key={row.state ?? ""}>
                    <td>{row.state ?? "–"}</td>
                    <td>{row.applied}</td>
                    <td>{row.unchanged}</td>
                    <td>{row.rejected}</td>
                    <td>{row.late}</td>
                    <td>{row.failed}</td>
                    <td>{row.overBudget}</td>
                    <td>{row.badPercent}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h2>Flagged messages</h2>
          {now.flaggedMessages.length === 0 ? (
            <p className="quiet">None.</p>
          ) : (
            <table data-testid="flagged-messages">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>World</th>
                  <th>Seat</th>
                  <th>Stage</th>
                  <th>Message</th>
                  <th>Matched</th>
                  <th>Action</th>
                  <th>Filter</th>
                </tr>
              </thead>
              <tbody>
                {now.flaggedMessages.map((message) => (
                  <tr key={`${message.at}-${message.world}-${message.seat}-${message.mediator}`}>
                    <td>{time(message.at)}</td>
                    <td>{message.world ?? "–"}</td>
                    <td>{message.seat}</td>
                    <td>{message.stage ?? "–"}</td>
                    <td>{message.text}</td>
                    <td>{message.matched.join(", ")}</td>
                    <td>{message.action === "withhold" ? "Withheld" : "Flagged"}</td>
                    <td>{message.mediator}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h2>Notes for review</h2>
          {now.heldNotes.length === 0 ? (
            <p className="quiet">None.</p>
          ) : (
            <table data-testid="held-notes">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>World</th>
                  <th>Seat</th>
                  <th>Round</th>
                  <th>Note</th>
                  <th>Matched</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {now.heldNotes.map((note) => (
                  <tr key={`${note.at}-${note.world}-${note.seat}-${note.stage}`}>
                    <td>{time(note.at)}</td>
                    <td>{note.world ?? "–"}</td>
                    <td>{note.seat}</td>
                    <td>{note.round ?? "–"}</td>
                    <td data-testid="held-note-text">{note.text}</td>
                    <td data-testid="held-note-matched">{note.matched.join(", ")}</td>
                    <td data-testid="held-note-action">
                      {note.action === "withhold" ? "Withheld" : "Flagged"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </main>
  );
}

function Count({ label, value, id }: { label: string; value: number; id: string }) {
  return (
    <div className="count">
      <strong data-testid={id}>{value}</strong>
      <span>{label}</span>
    </div>
  );
}
