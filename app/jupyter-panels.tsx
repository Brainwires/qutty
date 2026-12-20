// Collapsible sidebars for Qutty's native Jupyter Notebook tile:
// - Table of Contents (Markdown heading outline)
// - Live Variable Explorer (name, type, shape, value preview + filter + refresh)

import { useState } from "denext";
import type {
  JupyterVariable,
  NotebookTocItem,
} from "../lib/jupyter/nbformat.ts";

export function JupyterTocPanel(props: {
  items: readonly NotebookTocItem[];
  activeCellId: string | null;
  onSelect(cellId: string): void;
  onClose(): void;
}) {
  return (
    <aside class="jup-side jup-toc" data-testid="jup-toc-panel">
      <div class="jup-side-head">
        <span>Outline ({props.items.length})</span>
        <button
          type="button"
          class="jup-act-btn"
          title="Close Outline"
          onClick={props.onClose}
        >
          ×
        </button>
      </div>
      {props.items.length === 0
        ? (
          <p class="jup-side-empty">
            Add Markdown headings (<code># Title</code>,{" "}
            <code>## Section</code>) to build an outline.
          </p>
        )
        : (
          <ul class="jup-toc-list">
            {props.items.map((item, idx) => (
              <li key={`${item.cellId}-${idx}`}>
                <button
                  type="button"
                  class={`jup-toc-item is-l${item.level}${
                    props.activeCellId === item.cellId ? " is-active" : ""
                  }`}
                  onClick={() => props.onSelect(item.cellId)}
                >
                  {item.text}
                </button>
              </li>
            ))}
          </ul>
        )}
    </aside>
  );
}

export function JupyterVariablesPanel(props: {
  variables: readonly JupyterVariable[];
  kernelLabel: string;
  onRefresh(): void;
  onClose(): void;
}) {
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const shown = q
    ? props.variables.filter((v) =>
      v.name.toLowerCase().includes(q) ||
      v.type.toLowerCase().includes(q) ||
      v.value.toLowerCase().includes(q)
    )
    : props.variables;

  return (
    <aside class="jup-side jup-vars" data-testid="jup-vars-panel">
      <div class="jup-side-head">
        <span>Variables ({props.variables.length})</span>
        <div class="jup-cell-acts">
          <button
            type="button"
            class="jup-act-btn"
            title="Refresh variables from live kernel"
            onClick={props.onRefresh}
          >
            ↻
          </button>
          <button
            type="button"
            class="jup-act-btn"
            title="Close Variable Explorer"
            onClick={props.onClose}
          >
            ×
          </button>
        </div>
      </div>
      <div class="jup-vars-sub">
        <span class="jup-vars-kernel">{props.kernelLabel}</span>
        <input
          type="text"
          class="jup-input jup-vars-filter"
          placeholder="Filter variables…"
          value={filter}
          onInput={(e) =>
            setFilter((e.currentTarget as HTMLInputElement).value)}
        />
      </div>
      {shown.length === 0
        ? (
          <p class="jup-side-empty">
            {props.variables.length === 0
              ? "Run a code cell to inspect live variables in memory."
              : "No variables match filter."}
          </p>
        )
        : (
          <div class="jup-vars-table-wrap">
            <table class="jup-vars-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Shape</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((v) => (
                  <tr key={v.name} data-testid="jup-var-row">
                    <td class="jup-var-name">{v.name}</td>
                    <td class="jup-var-type">{v.type}</td>
                    <td class="jup-var-shape">{v.shape ?? "—"}</td>
                    <td class="jup-var-val" title={v.value}>{v.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </aside>
  );
}
