import type { PromptTemplate, TemplateDraft } from '../../shared/types'

/**
 * Starter prompts (1.1.0): templates marked `starter` are buttons on the
 * empty chat. One click fills what Qclod knows by itself (`{{project}}`,
 * `{{branch}}`…) and sends the text as the first message.
 */

/** How many buttons the empty chat shows; the rest are behind «Ещё…». */
export const STARTER_BUTTONS = 6

/** The owner's order: by `order`, a starter without one after the rest, the older first among equals. */
export function orderedStarters(templates: PromptTemplate[]): PromptTemplate[] {
  return templates
    .filter((t) => t.starter === true)
    .sort(
      (a, b) =>
        (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id)
    )
}

/** A starter with no projects is for every project; otherwise for the ones it names (projectKey). */
export function starterShownIn(template: PromptTemplate, project: string): boolean {
  if (template.starter !== true) return false
  return !template.projects || template.projects.length === 0 || template.projects.includes(project)
}

/** The buttons of one project's empty chat, in the owner's order. */
export function startersFor(templates: PromptTemplate[], project: string): PromptTemplate[] {
  return orderedStarters(templates).filter((t) => starterShownIn(t, project))
}

/** A template as a draft that changes nothing but what `patch` names. */
function redraft(t: PromptTemplate, patch: Partial<TemplateDraft>): TemplateDraft {
  return { id: t.id, title: t.title, body: t.body, origin: t.origin, ...patch }
}

/**
 * Moving a starter one place up (-1) or down (+1) among all the starters:
 * the drafts to save, every starter numbered anew where its number changed.
 * Nothing to move — no drafts.
 */
export function moveStarter(templates: PromptTemplate[], id: string, step: -1 | 1): TemplateDraft[] {
  const list = orderedStarters(templates)
  const from = list.findIndex((t) => t.id === id)
  const to = from + step
  if (from < 0 || to < 0 || to >= list.length) return []
  const moved = [...list]
  moved.splice(to, 0, ...moved.splice(from, 1))
  return moved.flatMap((t, index) => (t.order === index ? [] : [redraft(t, { order: index })]))
}

/** «Добавить примеры»: three starters to edit into one's own. */
export const EXAMPLE_STARTERS: TemplateDraft[] = [
  {
    title: 'Изучи проект',
    body: [
      'Познакомься с проектом «{{project}}».',
      'Папка: {{path}}',
      '',
      '1. Посмотри структуру репозитория, README и манифесты пакетов и сборки.',
      '2. Коротко опиши архитектуру: из каких частей состоит проект и как они связаны.',
      '3. Скажи, как его запустить и как прогнать тесты.',
      '4. Отметь риски и слабые места, которые заметишь по дороге.',
      '',
      'Пока ничего не меняй. Если понадобится правка — сначала спроси.'
    ].join('\n'),
    origin: 'manual',
    starter: true
  },
  {
    title: 'Продолжим работу',
    body: [
      'Продолжаем работу над «{{project}}».',
      'Ветка: {{branch}}',
      '',
      'Посмотри git status и последние коммиты, недавние изменения и открытые TODO.',
      'Расскажи, на чём мы остановились, и предложи следующие шаги по порядку.',
      'К правкам не приступай, пока я не выберу шаг.'
    ].join('\n'),
    origin: 'manual',
    starter: true
  },
  {
    title: 'Ревью изменений',
    body: [
      'Сделай ревью изменений в «{{project}}».',
      'Ветка: {{branch}}',
      '',
      'Проверь незакоммиченный diff; если его нет — последние коммиты.',
      'Ищи ошибки, пропущенные случаи и риски.',
      'Выпиши находки по важности: сначала критичные, потом заметные, потом мелочи — с файлом и строкой.',
      'Файлы не меняй.'
    ].join('\n'),
    origin: 'manual',
    starter: true
  }
]
