import type { MegabrainApi, SearchHit, SpaceSummary } from "./api";

export type AtlasTab = "threads" | "files" | "contexts" | "members" | "roster";
export type AtlasPage = "dialog" | "tasks" | "settings" | "files";
export type AtlasGoal = {
  anchor: string;
  label: string;
  page?: AtlasPage;
  tab?: AtlasTab;
  role?: "owner" | "editor";
  space?: string;
  query?: string;
  kind?: "thread" | "space" | "message";
  suggest?: boolean;
};
export type Destination = {
  goal: AtlasGoal;
  spaceId?: string;
  threadId?: string;
  title: string;
  hit?: SearchHit;
};

export function privateQuestion(text: string) {
  return /(?:секр[а-яё]{1,9}|личн[а-яё]*|приватн[а-яё]*|конфиденциальн[а-яё]*|закрыт[а-яё]*)\s+(?:чат|тред|диалог|переписк|разговор)|никто кроме тебя|(?:private|secret|confidential) (?:chat|thread|conversation)|talk (?:to you )?privately|поговорить наедине/iu.test(
    text,
  );
}

const clean = (s: string) =>
  s
    .trim()
    .replace(/^[«"'“#]+|[»"'”?!.,]+$/gu, "")
    .trim();
const normalized = (s: string) => clean(s).toLowerCase().replace(/ё/g, String.fromCharCode(1077));
const destinations: [RegExp, AtlasGoal][] = [
  [/новый диалог|диалог[иа]?|личн\S* (?:чат|диалог)|new (?:chat|conversation)|private (?:chat|conversation)/iu, { anchor: "new-dialog", label: "Новый диалог" }],
  [/приглас|добав\S* (?:сотруд|участ|коллег)|invite/iu, { tab: "members", anchor: "invite", role: "owner", label: "Добавить участника" }],
  [/участник|members/i, { tab: "members", anchor: "members", label: "Участники" }],
  [/агенты|агентов|mcp|agents/i, { tab: "roster", anchor: "roster", label: "Агенты и MCP" }],
  [/созда\S* (?:нов\S+ )?контекст|новый контекст|new context/i, { tab: "contexts", anchor: "new-context", label: "Новый контекст", role: "editor" }],
  [/подключ\S* (?:нов\S+ )?контекст|добав\S* контекст|(?:attach|connect|add) (?:a )?context/i, { page: "dialog", anchor: "attach-context", label: "Подключить контекст" }],
  [/контекст|contexts/i, { tab: "contexts", anchor: "contexts", label: "Контексты" }],
  [/созда\S* (?:нов\S+ )?(?:пространство|спейс)|новое пространство|new space/i, { anchor: "new-space", label: "Новое пространство" }],
  [/созда\S* (?:нов\S+ )?тред|новый тред|new thread/i, { tab: "threads", anchor: "new-thread", label: "Создать тред", role: "editor" }],
  [/прикреп|прилож\S* файл|скрепк|attach (?:a )?file/i, { page: "dialog", anchor: "attach", label: "Приложить файлы" }],
  [/загруз\S* файл|upload (?:a )?file/i, { tab: "files", anchor: "upload", role: "editor", label: "Загрузить" }],
  [/файлы и ресурсы|файлы пространства|space files/i, { tab: "files", anchor: "files", label: "Файлы и ресурсы" }],
  [/мои файлы|^файлы$|my files/i, { page: "files", anchor: "nav-files", label: "Файлы" }],
  [/канал\S* уведомлен|notification channels/i, { page: "settings", anchor: "nav-settings", label: "Каналы уведомлений" }],
  [/звук|sound/i, { anchor: "sounds", label: "Звуки" }],
  [/настройки пользователя|^настройки$|preferences|user settings/i, { anchor: "preferences", label: "Настройки пользователя" }],
  [/уведомлен|колокольчик|notifications/i, { anchor: "bell", label: "Уведомления" }],
  [/поручени|\bjobs?\b|расписани/i, { page: "tasks", anchor: "nav-tasks", label: "Поручения" }],
  [/гид|обучени|орбиту|tutorial|tour/i, { anchor: "tour", label: "Гид по Meridian" }],
  [/^поиск$|^search$/i, { anchor: "search", label: "Поиск" }],
];

// Interpret the locally submitted utterance, never a quote, server event or model output.
// Restrict typo tolerance to a single transposition in known navigation verbs.
const verbs = /перекинуть|перекинь|перенести|перенеси|перейти|перейди|переключить|переключи|переключиться|переключись|перевести|переведи|отвести|отведи|открой|открыть|отправь|отправить|проведи|верни|покажи|показать|подсвети|подсветить/.source.split("|");
const forms = new Map<string, string>();
for (const verb of verbs) {
  forms.set(verb, verb);
  for (let i = 1; i < verb.length; i++) {
    forms.set(verb.slice(0, i - 1) + verb[i] + verb[i - 1] + verb.slice(i + 1), verb);
  }
}

export function addressedToAtlas(text: string) {
  return /^\s*@?(?:атлас|atlas|harness)(?:[,:!\s]|$)/iu.test(text);
}

function commandText(raw: string) {
  return raw
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/^@?(?:атлас|atlas|harness)[,!: ]+/iu, "")
    .replace(/[?!.]+$/u, "")
    .replace(
      /^(?:а |ну |слушай,? )?(?:ты )?(?:(?:можешь|можете|можем|можем ли мы|мог бы|мог бы ты|можно|давай|can you|could you|would you) )?(?:ты |ли ты )?(?:пожалуйста[, ]+|please )?(?:меня |мне )?/iu,
      "",
    )
    .replace(/^[а-яё]+/iu, (word) => forms.get(word.toLowerCase()) ?? word)
    .replace(/(?:,? пожалуйста| please| отсюда| from here)+$/iu, "")
    .replace(/(?:,? пожалуйста,?| отсюда) /iu, " ");
}

export function newDialogRequest(raw: string) {
  if (raw.length > 220 || /[\r\n]/u.test(raw)) return false;
  const text = commandText(raw);
  return (
    /^(?:перекинь|перекинуть|перенеси|перенести|перейди|перейти|переключи(?:сь)?|переключить(?:ся)?|перевести|переведи|проведи|отведи|отвести|отправь|отправить|открой|открыть|создай|создать|заведи|завести|сделай|начни|начать|начнём|начнем|перейдём|перейдем|уйдём|уйдем|перейдёмте)(?: меня| мне)?(?: в| на)? (?:новый (?:личный |приватный )?|личный |приватный |отдельный )(?:чат|диалог|разговор)(?: с (?:тобой|атласом))?$/iu.test(
      text,
    ) || /^(?:open|start|create|move|take|switch|go)(?: me)?(?: to| into)? (?:a )?(?:new (?:private )?|private )(?:chat|conversation|dialog)(?: with you)?$/iu.test(text)
  );
}

export function atlasIntent(raw: string): AtlasGoal | undefined {
  if (!raw.trim() || raw.length > 300 || /[\r\n]|https?:\/\//i.test(raw)) return;
  const text = commandText(raw);
  const command =
    /^(?:открой(?:те)?|открыть|перейди(?:те)?|перейти|перенеси(?:те)?|перенести|перекинь|перекинуть|переключи(?:сь)?|переключить(?:ся)?|отведи|проведи|верни|подсвети|подсветить|покажи(?:те)?|показать|найди|go to|open|highlight|show|take me to|find),?\s+/iu;
  const question = /^(?:где|как|how (?:do|can) i|where)\s+/iu.test(text);
  if (!question && !command.test(text)) return;
  if (
    !question &&
    /(?:^|\s)(?:напиши|создай|сделай|отправь|опубликуй|удали|добавь|скинь|подготовь|составь|напомни|пригласи|расскажи|write|create|send|delete|invite|summarize)\s/iu.test(text)
  )
    return;
  const rest = text
    .replace(command, "")
    .replace(/^(?:мне )?(?:пожалуйста,? )?(?:где (?:можно |я могу )?)?/iu, "")
    .replace(/^(?:(?:мне|меня|пожалуйста|me|the|в|к|раздел|вкладку|пункт меню)\s+)+/iu, "");
  const body = rest.startsWith("#") ? rest : clean(rest);
  const suggest = question || /^(?:найди|find) /iu.test(text);
  const thread = /(?:^|\s)(?:тред(?:е|у|а)?[, ]+|thread\s+|#)(.+)/iu.exec(body);
  const space = /(?:^|\s)(?:пространств[еоа]|спейс[еа]?|space)\s+(.+)/iu.exec(body);
  const split = (s: string) => s.split(/\s+(?:и |and )?(?:покажи|подсвети|show|highlight)|\s+(?:в|из|in)\s+(?:(?:пространстве|пространства|спейсе|space)\s+)?/iu)[0]!;
  const name = space ? clean(split(space[1]!)) : undefined;
  if (/^(?:треды|threads)$/iu.test(body)) return { anchor: "threads", tab: "threads", label: "Треды", suggest };
  if (thread && !/новый тред|созда\S* тред/i.test(body)) {
    const part = split(thread[1]!);
    const query = clean(part.replace(/^(?:про |по |about |где .*?(?:обсуждали|говорили|писали) (?:про )?)/iu, ""));
    if (!query || (/^(?:найди|покажи) /iu.test(text) && /(?:напиши|отправь|создай|удали)/iu.test(body))) return;
    const attach = /прикреп|скрепк|attach/i.test(body);
    return { kind: "thread", anchor: attach ? "thread-attach" : "thread", label: attach ? "Приложить файлы" : "Треды", query, space: name, suggest };
  }
  if (/^(?:личные сообщения|прямые сообщения|написать коллеге|direct messages)$/iu.test(body)) {
    return { anchor: "direct", label: "Личные сообщения", suggest };
  }
  const message = /(?:^|\s)(?:сообщение|message)\s+(?:про |о |about )?(.+)/iu.exec(body);
  if (message) return { kind: "message", anchor: "thread", label: "Треды", query: clean(message[1]!), suggest };
  if (space && /^(?:пространство|спейс|space) /iu.test(body)) return { kind: "space", anchor: "space", label: "Пространства", space: name, suggest };
  if (/^(?:найди|find) /iu.test(text)) return;
  if (!question && /^(?:покажи|show) /iu.test(text) && /^(?:мои |все |активные |последние |my |all )?(?:поручения|задания|jobs|уведомления)\s*$/iu.test(body)) return;
  const hit = destinations.find(([pattern]) => pattern.test(body))?.[1];
  if (hit) return { ...hit, space: hit.tab ? name : undefined, suggest };
  if (/^(пространства|спейсы|spaces)$/iu.test(body)) return { anchor: "space", kind: "space", label: "Пространства", suggest: true };
}

export async function resolveGoal(goal: AtlasGoal, client: MegabrainApi, here?: string): Promise<{ choices: Destination[]; more?: boolean }> {
  if (!goal.kind && !goal.tab) return { choices: [{ goal, title: goal.label }] };
  const res = await client.listSpaces();
  if (!res.ok) throw Error("offline");
  const visible = res.value.filter((s) => s.status === "active");
  let spaces = visible;
  if (goal.space) {
    const same = (s: SpaceSummary) => normalized(s.title) === normalized(goal.space!);
    spaces = visible.some(same) ? visible.filter(same) : visible.filter((s) => normalized(s.title).includes(normalized(goal.space!)));
  } else if (goal.tab && here) spaces = visible.filter((s) => s.id === here);
  if (!goal.query) return { choices: spaces.map((s) => ({ goal, spaceId: s.id, title: s.title })) };
  if (!spaces.length) return { choices: [] };
  const query = goal.query;
  const results = await client.searchWorkspace({
    query,
    types: goal.kind === "message" ? ["thread_message"] : ["thread", "thread_message"],
    ...(spaces.length === 1 ? { spaceId: spaces[0]!.id } : {}),
    limit: 30,
  });
  if (!results.ok) throw Error("offline");
  const choices: Destination[] = [];
  for (const hit of results.value.hits) {
    const space = spaces.find((s) => s.id === hit.spaceId);
    if (!space || !hit.threadId || !["thread", "thread_message"].includes(hit.kind)) continue;
    if (goal.kind === "message" && hit.kind !== "thread_message") continue;
    if (goal.kind === "thread" && choices.some((c) => c.spaceId === space.id && c.threadId === hit.threadId)) continue;
    choices.push({ goal, spaceId: space.id, threadId: hit.threadId, title: space.title + " → " + (hit.threadTitle || hit.title), hit });
  }
  // Names work even when a freshly created, empty thread is not indexed yet.
  if (goal.kind === "thread" && spaces.length === 1) {
    const space = spaces[0]!;
    const threads = await client.listThreads(space.id);
    if (threads.ok)
      for (const th of threads.value) {
        if (normalized(th.title).includes(normalized(query)) && !choices.some((c) => c.threadId === th.id))
          choices.push({ goal, spaceId: space.id, threadId: th.id, title: space.title + " → " + th.title });
      }
  }
  return { choices, more: results.value.hasMore };
}

export async function checkAccess(dest: Destination, client: MegabrainApi) {
  if (!dest.spaceId) return;
  const r = await client.getSpace(dest.spaceId);
  if (!r.ok || r.value.status !== "active" || r.value.id !== dest.spaceId) throw Error("missing");
  const role = dest.goal.role;
  if (role && r.value.role !== "owner" && r.value.role !== role) throw Error(role);
  if (dest.threadId) {
    const threads = await client.listThreads(dest.spaceId);
    if (!threads.ok || !threads.value.some((t) => t.id === dest.threadId && t.spaceId === dest.spaceId)) throw Error("missing");
    if (dest.goal.anchor === "thread-attach" && r.value.role === "viewer") throw Error("editor");
  }
}
