import type { T } from "@/lib/i18n";
import type { TourScene } from "@/lib/first-tour";

interface SceneCopy {
  message: string;
  target?: string;
  hint?: string;
  atlas?: string;
}

export function orbitCopy(t: T, scene: TourScene): SceneCopy {
  switch (scene) {
    case "prompt": return {
      message: t("Начнём в личном диалоге. Выбери поручение для Атласа."),
      target: t("Подготовь приглашение на показ «Орбиты»"),
    };
    case "composer": return { message: t("Отправь учебный запрос стрелкой вверх."), target: t("Отправить") };
    case "space": return {
      message: t("Заглянем в пространство команды «Орбита»."),
      atlas: t("Кого позвать и на какое время? В плане и переписке разные даты."),
      target: t("Орбита"),
    };
    case "threads": return {
      message: t("Тред — это обсуждение одной темы. Его видят участники пространства. Открой тред про показ."),
      target: "#" + t("показ"),
    };
    case "messages": return {
      message: t("Найди сообщение о переносе встречи."),
      hint: t("Ира рассказала про файл. А что написал Лев?"),
    };
    case "files": return { message: t("Время нашли! Список гостей поищем в файлах пространства."), target: t("Файлы и ресурсы") };
    case "plan": return { message: t("Открой план показа рядом с обсуждением."), target: t("План показа.docx") };
    case "readPlan": return {
      message: t("Что из плана нам ещё пригодится?"),
      hint: t("Команда изменила дату. А кого позвали на показ?"),
    };
    case "guests": return { message: t("Обе подсказки найдены! Закрой план."), target: t("Закрыть") };
    case "contexts": return {
      message: t("Контекст — это подборка источников для Атласа. Соберём файл и тред вместе."),
      target: t("Контексты"),
    };
    case "newContext": return { message: t("Создай подборку для приглашения."), target: t("Новый контекст") };
    case "nameContext": return { message: t("Название уже готово. Подтверди создание."), target: t("Создать") };
    case "sources": return { message: t("Добавь файл и тред в любом порядке."), target: t("+ Файл") };
    case "fileOnly": return {
      message: t("Добавь тред с новой датой."), target: t("+ Тред"),
      atlas: t("В плане есть гости, но дата устарела."),
    };
    case "threadOnly": return {
      message: t("Добавь план со списком гостей."), target: t("+ Файл"),
      atlas: t("Вижу перенос. Кого пригласить?"),
    };
    case "both": return { message: t("Подборка готова. Вернись в личный диалог."), target: t("Диалог") };
    case "dialog": return { message: t("Нажми «+» над полем ввода, чтобы подключить контекст."), target: "+" };
    case "picker": return { message: t("Выбери подборку с двумя источниками."), target: t("Показ") };
    case "selected": return { message: t("Проверь назначение. Подключаем подборку к этому чату."), target: t("Подключить") };
    case "attached": return { message: t("Источники подключены. Повтори поручение."), target: t("Собери приглашение по этим источникам") };
    case "date": return {
      message: t("Какой день поставим в приглашении?"),
      atlas: t("В плане и в треде разные даты. Сверим источники."),
      hint: t("План составили в понедельник. Во вторник Лев сообщил о переносе."),
    };
    case "draft": return {
      message: t("Верно! Открой черновик и проверь обе подсказки."), target: t("Приглашение.docx"),
      atlas: t("Гостей взял из плана, а время — из треда."),
    };
    case "review": case "reward": return {
      message: t("Первое поручение выполнено! Приглашение никому не отправлялось."),
      target: t("Вернуться к работе"),
    };
  }
}
