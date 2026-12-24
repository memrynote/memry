// Compile-time contract between the Rust task views (generated bindings) and the domain types the
// renderer uses. `pnpm typecheck` checks this file through tsconfig.web.json; a drift makes an
// `Expect` below resolve to `false` and stops the typecheck.
import type { Project, RepeatConfig, Task } from '@memry/domain-tasks'
import type { ProjectView, TaskListItemView, TaskView } from './bindings'

type Expect<T extends true> = T
type Assignable<From, To> = [From] extends [To] ? true : false
type Not<T extends boolean> = T extends true ? false : true
type NoKeys<T> = [T] extends [never] ? true : false

// The view fields typed wider than the domain union; `toTask` in services/tasks-service.ts casts
// each one back to the domain type.
type WidenedTaskField = 'priority' | 'repeatConfig' | 'repeatFrom' | 'fields'

export type TaskKeySetsMatch = [
  Expect<NoKeys<Exclude<keyof TaskListItemView, keyof Task>>>,
  Expect<NoKeys<Exclude<keyof Task, keyof TaskListItemView>>>
]

export type ProjectKeySetsMatch = [
  Expect<NoKeys<Exclude<keyof ProjectView, keyof Project>>>,
  Expect<NoKeys<Exclude<keyof Project, keyof ProjectView>>>
]

// Domain fields are optional where the view always sends a value, so the domain side is `Required`.
export type TaskFieldsAgree = [
  Expect<
    Assignable<Omit<TaskListItemView, WidenedTaskField>, Omit<Required<Task>, WidenedTaskField>>
  >,
  Expect<
    Assignable<Omit<Required<Task>, WidenedTaskField>, Omit<TaskListItemView, WidenedTaskField>>
  >
]

// A domain value fits each widened view field; the reverse fails, which is why `toTask` casts.
export type WidenedTaskFieldsHoldDomainValues = [
  Expect<Assignable<Task['priority'], TaskView['priority']>>,
  Expect<Assignable<Required<RepeatConfig> | null, TaskView['repeatConfig']>>,
  Expect<Assignable<Task['repeatFrom'], TaskView['repeatFrom']>>,
  Expect<Assignable<Required<Task>['fields'], TaskView['fields']>>,
  Expect<Not<Assignable<TaskView['priority'], Task['priority']>>>,
  Expect<Not<Assignable<TaskView['repeatConfig'], Task['repeatConfig']>>>,
  Expect<Not<Assignable<TaskView['repeatFrom'], Task['repeatFrom']>>>,
  Expect<Not<Assignable<TaskView['fields'], Required<Task>['fields']>>>
]

export type ProjectViewMatchesProject = [
  Expect<Assignable<ProjectView, Project>>,
  Expect<Assignable<Required<Project>, ProjectView>>
]
