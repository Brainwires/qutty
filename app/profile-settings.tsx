// Settings → Links & web → Profiles (lib/web/profiles.ts): the browser profiles, each a separate
// web identity with its own cookies and site data, History, bookmarks, favicons, permission
// answers and site zoom. Add one, rename it, give it a colour, open a window with it, delete it
// (asked first: its data goes with it). Default is always there and cannot be deleted; the
// profile this window uses cannot be deleted from it.

import { useState } from "denext";
import { MAX_PROFILE_NAME, PROFILE_COLORS } from "../lib/web/profiles.ts";
import { useProfiles } from "./use-profiles.ts";
import { useWindowProfile } from "./web-stores.ts";

export function ProfileSettingsSection() {
  const profiles = useProfiles();
  const here = useWindowProfile();
  const [newName, setNewName] = useState("");
  /** A name as typed (saved when the field is left or on Enter). */
  const [draft, setDraft] = useState<{ id: string; name: string } | null>(
    null,
  );
  /** The profile whose deletion is being asked about. */
  const [asking, setAsking] = useState<string | null>(null);
  /** What the last deletion could not clear, said once. */
  const [note, setNote] = useState<string | null>(null);
  const enterBlurs = (e: { key: string; target: EventTarget | null }) => {
    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
  };
  const add = async () => {
    const made = await profiles.add(newName);
    if (made) setNewName("");
  };
  const askedProfile = profiles.profiles.find((p) => p.id === asking);

  return (
    <div class="profiles" data-testid="profiles">
      <ul class="profile-list" aria-label="Profiles">
        {profiles.profiles.map((p) => (
          <li
            class="profile-row"
            data-testid="profile-row"
            data-profile={p.id}
            data-color={p.color}
            key={p.id}
          >
            <span
              class="profile-dot"
              style={{ background: p.color }}
              aria-hidden="true"
            />
            <input
              type="text"
              class="profile-name"
              data-testid="profile-name"
              aria-label={`${p.name}'s name`}
              spellcheck={false}
              autocomplete="off"
              maxLength={MAX_PROFILE_NAME}
              value={draft?.id === p.id ? draft.name : p.name}
              onInput={(e) =>
                setDraft({
                  id: p.id,
                  name: (e.target as HTMLInputElement).value,
                })}
              onBlur={() => {
                if (draft?.id === p.id) {
                  profiles.update(p.id, { name: draft.name });
                }
                setDraft(null);
              }}
              onKeyDown={enterBlurs}
            />
            {p.id === here && (
              <span class="profile-here" data-testid="profile-here">
                This window
              </span>
            )}
            <span class="profile-colors" role="radiogroup" aria-label="Colour">
              {PROFILE_COLORS.map((c) => (
                <button
                  type="button"
                  class={`profile-swatch${c === p.color ? " is-on" : ""}`}
                  data-testid="profile-color"
                  data-color={c}
                  role="radio"
                  aria-checked={c === p.color}
                  aria-label={c}
                  style={{ background: c }}
                  key={c}
                  onClick={() => profiles.update(p.id, { color: c })}
                />
              ))}
            </span>
            {profiles.canOpenWindow && (
              <button
                type="button"
                class="btn-quiet"
                data-testid="profile-open"
                title={`Open a new window whose web tiles use ${p.name}`}
                onClick={() => profiles.openWindow(p.id)}
              >
                Open window
              </button>
            )}
            {p.id !== "default" && (
              <button
                type="button"
                class="btn-quiet is-danger"
                data-testid="profile-delete"
                disabled={p.id === here}
                title={p.id === here
                  ? "This window uses it: delete it from another window"
                  : `Delete ${p.name} and its data`}
                onClick={() => {
                  setNote(null);
                  setAsking(p.id);
                }}
              >
                Delete
              </button>
            )}
          </li>
        ))}
      </ul>
      {askedProfile && (
        <div class="profile-confirm" data-testid="profile-confirm" role="alert">
          <span>
            Delete{" "}
            <strong>{askedProfile.name}</strong>? Its History, bookmarks,
            favicons, site permissions and zoom are deleted, and its cookies and
            site data with them. Windows using it keep their tiles.
          </span>
          <button
            type="button"
            class="btn-quiet"
            data-testid="profile-delete-cancel"
            onClick={() =>
              setAsking(null)}
          >
            Cancel
          </button>
          <button
            type="button"
            class="btn-quiet is-danger"
            data-testid="profile-delete-confirm"
            onClick={async () => {
              const id = askedProfile.id;
              setAsking(null);
              const done = await profiles.remove(id);
              if (!done.partition && profiles.canOpenWindow) {
                setNote(
                  "Its cookies and site data stay on disk until a Qutty update can clear them.",
                );
              }
            }}
          >
            Delete
          </button>
        </div>
      )}
      {note && (
        <span class="field-hint" data-testid="profile-delete-note">
          {note}
        </span>
      )}
      <div class="profile-add">
        <input
          type="text"
          class="profile-name"
          data-testid="profile-new-name"
          placeholder="New profile name"
          spellcheck={false}
          autocomplete="off"
          maxLength={MAX_PROFILE_NAME}
          value={newName}
          onInput={(e) => setNewName((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void add();
          }}
        />
        <button
          type="button"
          class="btn-quiet"
          data-testid="profile-add"
          disabled={newName.trim() === ""}
          onClick={() => void add()}
        >
          Add profile
        </button>
      </div>
      <span class="field-hint">
        Each profile is a separate web identity: its own cookies and logins,
        History, bookmarks, favicons, site permissions and zoom. A window's web
        tiles use its profile; open one with Window → New Window:
        &lt;profile&gt; or here. A web tile moved to a window with another
        profile reloads in that one.
      </span>
    </div>
  );
}
