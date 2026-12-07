"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast2 } from "@/components/port/kit";
import {
  acceptLlamaProfile,
  askLlamaDocuments,
  reviewLlamaSection,
  reviewLlamaSuggestion,
  setLlamaCloudFirm,
} from "@/modules/llama/actions";
import type { LlamaReviewData } from "@/modules/llama/review";

/**
 * Staff review of LlamaParse readings on a matter. Suggestions stay suggestions until a person
 * accepts them. The authenticator code is the same step-up the other document actions use.
 */
export function LlamaReview({ data }: { data: LlamaReviewData }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [question, setQuestion] = useState("");
  const [personId, setPersonId] = useState(data.people.find((person) => person.indexReady)?.id ?? data.people[0]?.id ?? "");
  const [busy, setBusy] = useState(false);

  const readyCode = () => {
    if (!/^\d{6}$/.test(code.trim())) {
      toast2("Enter the six-digit code from your authenticator app.", { kind: "bad", sub: "Nothing was changed." });
      return null;
    }
    return code.trim();
  };

  const run = async (work: () => Promise<{ error: string } | { ok: true; birthConflict?: boolean; birthUpdated?: boolean; answer?: string }>) => {
    if (busy) return;
    setBusy(true);
    const result = await work();
    setBusy(false);
    if ("error" in result) {
      toast2(result.error, { kind: "bad", sub: "Nothing was changed." });
      return;
    }
    if (result.answer) toast2("Answer saved", { kind: "ok", sub: "Citations are from this client’s documents." });
    else if (result.birthConflict) toast2("Profile saved", { kind: "warn", sub: "The date of birth already on the profile was left as it is." });
    else toast2(result.birthUpdated ? "Profile saved, including the date of birth" : "Saved", { kind: "ok", sub: "The previous value is still in the history." });
    router.refresh();
  };

  return (
    <section className="panel" aria-labelledby="llama-reading-title" style={{ marginTop: 22 }}>
      <h2 id="llama-reading-title">Document reading</h2>
      <p>
        Readings are suggestions from the firm’s document check. Nothing is written onto the profile until someone accepts it.
        Accepting a type here does not mark a checklist item received. A passport date is a reminder, not an immigration decision.
      </p>
      {data.owner ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const step = readyCode();
            if (!step) return;
            const note = reason.trim();
            if (note.length < 3) {
              toast2("Add a short reason.", { kind: "bad", sub: "Nothing was changed." });
              return;
            }
            void run(() => setLlamaCloudFirm({ organizationId: data.organizationId, enabled: !data.firmEnabled, reason: note, code: step }));
          }}
        >
          <p>
            {data.firmEnabled ? "This firm has opted in." : "This firm has not opted in."}{" "}
            {data.globalEnabled ? "The platform switch is on." : "The platform switch is off, so nothing is sent."}
          </p>
          <label className="fld">
            Reason
            <input className="inp" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} required />
          </label>
          <button className="btn s sm" type="submit" disabled={busy}>
            {data.firmEnabled ? "Turn document reading off" : "Turn document reading on"}
          </button>
        </form>
      ) : null}
      {!data.effective ? <p>Document reading is off. Uploads stay in Casevoya and are not sent out.</p> : null}

      <h3>Checklist</h3>
      {data.gaps.length === 0 ? (
        <p>No open checklist item is missing a matching reading. Items that do not name a known document type are left to the usual review.</p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Person</th>
              <th>Checklist item</th>
              <th>Reading</th>
            </tr>
          </thead>
          <tbody>
            {data.gaps.map((gap) => (
              <tr key={gap.requestId}>
                <td>{gap.personName}</td>
                <td>{gap.purpose}</td>
                <td>
                  <span className={gap.state === "missing" ? "bd bad" : "bd rev"}>
                    <i></i>
                    {gap.state === "missing" ? "Missing" : "Needs review"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Document types</h3>
      {data.sections.length === 0 ? (
        <p>No reading yet. A clean ordinary file is queued after the firm and the platform have both turned this on.</p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Person</th>
              <th>Type</th>
              <th>Pages</th>
              <th>Confidence</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data.sections.map((section) => (
              <tr key={section.id}>
                <td>{section.personName}</td>
                <td>
                  {section.typeLabel}
                  {section.reasoning ? <span className="mu"> {section.reasoning}</span> : null}
                </td>
                <td>{section.pages}</td>
                <td>{section.confidence}</td>
                <td>
                  {section.status === "suggested" ? (
                    <>
                      <button
                        className="btn s sm"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const step = readyCode();
                          if (!step) return;
                          void run(() => reviewLlamaSection({ organizationId: data.organizationId, sectionId: section.id, decision: "accepted", code: step }));
                        }}
                      >
                        Accept type
                      </button>
                      <button
                        className="btn s sm"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const step = readyCode();
                          if (!step) return;
                          void run(() => reviewLlamaSection({ organizationId: data.organizationId, sectionId: section.id, decision: "rejected", code: step }));
                        }}
                      >
                        Reject type
                      </button>
                    </>
                  ) : (
                    <span className={section.status === "accepted" ? "bd ok" : "bd bad"}>
                      <i></i>
                      {section.status === "accepted" ? "Accepted" : "Rejected"}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Profile suggestions</h3>
      {data.identity.length === 0 ? (
        <p>No passport or identity reading is waiting.</p>
      ) : (
        data.identity.map((group) => (
          <div key={group.sectionId}>
            <h4>
              {group.personName} · {group.typeLabel}
            </h4>
            <table className="t">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Suggested value</th>
                  <th>Citation</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {group.fields.map((field) => (
                  <tr key={field.id}>
                    <td>{field.label}</td>
                    <td>
                      {field.value || "Missing"}
                      {field.expiry === "expired" ? (
                        <span className="bd bad">
                          <i></i>Expired
                        </span>
                      ) : null}
                      {field.expiry === "soon" ? (
                        <span className="bd rev">
                          <i></i>Expires within 6 months
                        </span>
                      ) : null}
                    </td>
                    <td>{field.citation}</td>
                    <td>
                      {field.status === "needs_review" ? (
                        <span className="bd rev">
                          <i></i>
                          {field.value ? "Low confidence" : "Missing"}
                        </span>
                      ) : null}
                      {field.status === "suggested" || field.status === "needs_review" ? (
                        <>
                          {field.status === "needs_review" && field.value ? (
                            <button
                              className="btn s sm"
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                const step = readyCode();
                                if (!step) return;
                                void run(() =>
                                  reviewLlamaSuggestion({ organizationId: data.organizationId, suggestionId: field.id, decision: "accepted", code: step }),
                                );
                              }}
                            >
                              Accept
                            </button>
                          ) : null}
                          <button
                            className="btn s sm"
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const step = readyCode();
                              if (!step) return;
                              void run(() =>
                                reviewLlamaSuggestion({ organizationId: data.organizationId, suggestionId: field.id, decision: "rejected", code: step }),
                              );
                            }}
                          >
                            Reject
                          </button>
                        </>
                      ) : (
                        field.status
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button
              className="btn p sm"
              type="button"
              disabled={busy}
              onClick={() => {
                const step = readyCode();
                if (!step) return;
                void run(() => acceptLlamaProfile({ organizationId: data.organizationId, sectionId: group.sectionId, code: step }));
              }}
            >
              Save to profile
            </button>
            <p>A national identity number is not stored as a passport number. A date of birth already on the profile is left as it is.</p>
          </div>
        ))
      )}

      <h3>Figures</h3>
      {data.figures.length === 0 ? (
        <p>No bank-statement or pay-stub figures are waiting. Figures are not posted to the ledger.</p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Person</th>
              <th>Field</th>
              <th>Value</th>
              <th>Citation</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data.figures.map((figure) => (
              <tr key={figure.id}>
                <td>{figure.personName}</td>
                <td>{figure.label}</td>
                <td>{figure.value || "Missing"}</td>
                <td>{figure.citation}</td>
                <td>
                  {figure.status === "needs_review" ? (
                    <span className="bd rev">
                      <i></i>
                      {figure.value ? "Low confidence" : "Missing"}
                    </span>
                  ) : null}
                  {figure.status === "suggested" || figure.status === "needs_review" ? (
                    <>
                      <button
                        className="btn s sm"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const step = readyCode();
                          if (!step) return;
                          void run(() =>
                            reviewLlamaSuggestion({ organizationId: data.organizationId, suggestionId: figure.id, decision: "accepted", code: step }),
                          );
                        }}
                      >
                        Accept
                      </button>
                      <button
                        className="btn s sm"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const step = readyCode();
                          if (!step) return;
                          void run(() =>
                            reviewLlamaSuggestion({ organizationId: data.organizationId, suggestionId: figure.id, decision: "rejected", code: step }),
                          );
                        }}
                      >
                        Reject
                      </button>
                    </>
                  ) : (
                    figure.status
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Ask this client’s documents</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!personId) return;
          void run(async () => {
            const result = await askLlamaDocuments({
              organizationId: data.organizationId,
              matterId: data.matterId,
              personId,
              question,
            });
            return result;
          });
        }}
      >
        <label className="fld">
          Client
          <select className="sel" value={personId} onChange={(event) => setPersonId(event.target.value)}>
            {data.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
                {person.indexReady ? "" : " (not searchable yet)"}
              </option>
            ))}
          </select>
        </label>
        <label className="fld">
          Question
          <textarea className="ta" value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={1000} rows={3} />
        </label>
        <button className="btn p sm" type="submit" disabled={busy || !data.effective}>
          Ask
        </button>
      </form>
      {data.answers.map((answer) => (
        <article key={answer.id}>
          <h4>{answer.personName}</h4>
          <p>{answer.question}</p>
          <p>{answer.answer}</p>
          <ul>
            {answer.citations.map((item) => (
              <li key={`${answer.id}-${item.filename}-${item.pages}`}>
                {item.filename}, {item.pages}: {item.quote}
              </li>
            ))}
          </ul>
        </article>
      ))}

      <label className="fld">
        Authenticator code
        <input
          className="inp"
          inputMode="numeric"
          autoComplete="one-time-code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          maxLength={6}
        />
      </label>
    </section>
  );
}
