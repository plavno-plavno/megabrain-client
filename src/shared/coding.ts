export type CodingProject = { id: string; owner: string; name: string; label: string; provider: "codex"; local: boolean };
export type CodingTask = {
  id: string;
  revision: number;
  space: string;
  thread: string;
  project: string;
  author: string;
  sender: string;
  owner: string;
  recipient: string;
  label: string;
  brief: string;
  discussion: string[];
  result?: string;
  updated: number;
  state: "queued" | "question" | "running" | "review" | "declined" | "cancelled" | "failed" | "published";
};
export type CodingBoard = { projects: CodingProject[]; tasks: CodingTask[] };
