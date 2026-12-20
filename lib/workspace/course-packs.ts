/**
 * Built-in University & CS Education Course Starter Packs (built directly on Qutty's declarative
 * `.qutty.json` project template schema).
 *
 * Zero-account, 100% local-first multi-tile workspaces designed so professors can drop a starter
 * pack into a syllabus or GitHub Classroom repo and eliminate week-1 laptop setup pain.
 *
 * Client-safe and pure.
 *
 * @module
 */

import {
  type QuttyProjectTemplate,
  serializeProjectTemplate,
} from "./project-template.ts";

export interface CourseStarterPack {
  readonly id: string;
  readonly name: string;
  readonly courseTag: string;
  readonly summary: string;
  readonly replaces: string;
  readonly template: QuttyProjectTemplate;
}

export const COURSE_STARTER_PACKS: readonly CourseStarterPack[] = [
  {
    id: "cs-systems",
    name: "CS 101 / Systems & OS",
    courseTag: "Systems",
    summary: "Shell + Code Editor + Git Source Control + Test Runner",
    replaces: "VS Code + Terminal + Git GUI",
    template: {
      version: 1,
      name: "CS Systems & OS Workbench",
      layout: "master-stack",
      tiles: [
        { kind: "terminal", title: "Shell" },
        { kind: "editor", mode: "code" },
        { kind: "scm" },
        { kind: "tests" },
      ],
    },
  },
  {
    id: "cs-databases-web",
    name: "Databases & Web Dev",
    courseTag: "DB + Web",
    summary:
      "SQLite/Postgres Explorer + API Client + Local Web Playground + Terminal",
    replaces: "Postman + TablePlus/DBeaver + CodePen + Terminal",
    template: {
      version: 1,
      name: "Databases & Web Dev Lab",
      layout: "grid",
      tiles: [
        { kind: "db", engine: "sqlite", label: "Course DB" },
        { kind: "api" },
        { kind: "playground", templateId: "vanilla-counter" },
        { kind: "terminal", title: "Dev Server" },
      ],
    },
  },
  {
    id: "cs-data-science",
    name: "Data Science & ML (Jupyter)",
    courseTag: "Jupyter",
    summary: "Jupyter Notebook/Lab + Terminal + Database Explorer + Git",
    replaces: "Anaconda Navigator + Jupyter Browser Tabs + Terminal + Git",
    template: {
      version: 1,
      name: "Data Science & ML Lab",
      layout: "master-stack",
      tiles: [
        { kind: "jupyter", tab: "notebook" },
        { kind: "terminal", title: "Python / Env" },
        { kind: "db", engine: "sqlite", label: "Dataset DB" },
        { kind: "scm" },
      ],
    },
  },
  {
    id: "cs-cloud-gpu",
    name: "Distributed / Remote GPU Lab",
    courseTag: "SSH + GPU",
    summary: "Remote SSH JupyterLab + Containers & Ports + Shell + Git",
    replaces: "SSH tunnels + Docker Desktop UI + Browser + Terminal",
    template: {
      version: 1,
      name: "Distributed & Remote GPU Lab",
      layout: "grid",
      tiles: [
        { kind: "jupyter", tab: "ssh" },
        { kind: "containers", tab: "containers" },
        { kind: "terminal", title: "Cluster Shell" },
        { kind: "scm" },
      ],
    },
  },
];

export function coursePackById(id: string): CourseStarterPack | undefined {
  return COURSE_STARTER_PACKS.find((p) => p.id === id);
}

/** Export a Course Starter Pack as a ready-to-commit `.qutty.json` syllabus file. */
export function coursePackToJson(pack: CourseStarterPack): string {
  return serializeProjectTemplate(pack.template);
}
