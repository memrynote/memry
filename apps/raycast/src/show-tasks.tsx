import { Action, ActionPanel, Alert, Color, confirmAlert, Icon, Keyboard, List, showToast, Toast } from "@raycast/api";
import type { Image } from "@raycast/api";
import { showFailureToast, useCachedPromise, usePromise } from "@raycast/utils";
import { useState } from "react";
import type { Cli } from "./cli/locate";
import { readiness } from "./cli/readiness";
import { performAction, ReadinessView } from "./cli/readiness-ui";
import { fromLocalDate, localDate } from "./dates";
import { taskLink } from "./links";
import { listWrite } from "./list-write";
import type { Project } from "./model/project";
import { isPriority, PRIORITIES } from "./model/task";
import type { Priority, Task } from "./model/task";
import { openInApp } from "./open-in-app";
import { PRIORITY_ICONS, TaskForm } from "./task-form";
import {
  deleteTask,
  DUE_PRESETS,
  listProjects,
  listTasks,
  setCompleted,
  TASK_SECTIONS,
  tasksBySection,
  undoable,
  undoComplete,
  updateTask,
} from "./tasks";
import type { TaskSection } from "./tasks";

const SECTION_TITLES: Record<TaskSection, string> = { overdue: "Overdue", today: "Today", upcoming: "Upcoming" };

/** The dropdown value of All Projects; a project id is never empty. */
const ALL_PROJECTS = "";

export default function Command() {
  const { data: ready, error } = usePromise(readiness);
  if (error) {
    return (
      <List>
        <List.EmptyView icon={Icon.Warning} title="Could not reach MemryNote" description={error.message} />
      </List>
    );
  }
  if (!ready) return <List isLoading />;
  if (ready.state !== "ready") return <ReadinessView readiness={ready} />;
  return <ShowTasks cli={ready.cli} />;
}

/** What a task action is called in its toasts (`message` defaults to the task's title), and the Undo its success toast offers. */
type Step = { done: string; failed: string; message?: string; undo?: () => void };

/** A task write: `run` it, `change` the rows at once (they come back if it fails), and `confirm` first when given. */
type Act = (
  task: Task,
  step: Step,
  run: () => Promise<unknown>,
  change: (tasks: Task[]) => Task[],
  confirm?: () => Promise<boolean>,
) => void;

const without = (id: string) => (tasks: Task[]) => tasks.filter((task) => task.id !== id);
const patched = (id: string, patch: Partial<Task>) => (tasks: Task[]) =>
  tasks.map((task) => (task.id === id ? { ...task, ...patch } : task));

function ShowTasks({ cli }: { cli: Cli }) {
  const [projectId, setProjectId] = useState(ALL_PROJECTS);
  const { data, isLoading, mutate, revalidate } = useCachedPromise(listTasks, [cli], {
    failureToastOptions: { title: "Could not load the tasks" },
  });
  const projects = useCachedPromise(listProjects, [cli], {
    failureToastOptions: { title: "Could not load the projects" },
  });
  const projectsById = new Map((projects.data ?? []).map((project) => [project.id, project]));
  const sections = data ? tasksBySection(data, projectId || undefined) : undefined;

  const act: Act = (task, step, run, change, confirm) =>
    void (async () => {
      try {
        const result = await listWrite(
          run,
          (update) => mutate(update, { optimisticUpdate: (list) => list && { ...list, tasks: change(list.tasks) } }),
          confirm,
        );
        if (!result.ran) return;
        const { undo } = step;
        await showToast({
          style: Toast.Style.Success,
          title: step.done,
          message: step.message ?? task.title,
          primaryAction: undo
            ? { title: "Undo", shortcut: { modifiers: ["cmd"], key: "z" }, onAction: undo }
            : undefined,
        });
      } catch (failure) {
        console.warn(`${step.failed} (task ${task.id})`, failure);
        await showFailureToast(failure, { title: step.failed });
      }
    })();

  return (
    <List
      isLoading={isLoading || projects.isLoading}
      searchBarPlaceholder="Filter tasks"
      searchBarAccessory={
        <List.Dropdown tooltip="Project" storeValue onChange={setProjectId}>
          <List.Dropdown.Item title="All Projects" value={ALL_PROJECTS} icon={Icon.List} />
          {(projects.data ?? [])
            .filter((project) => !project.archived)
            .map((project) => (
              <List.Dropdown.Item
                key={project.id}
                title={project.name}
                value={project.id}
                icon={projectIcon(project)}
              />
            ))}
        </List.Dropdown>
      }
    >
      <List.EmptyView
        icon={Icon.CheckCircle}
        title="No tasks due"
        description="Nothing is overdue, due today or due in the next week."
      />
      {sections &&
        TASK_SECTIONS.map((section) => (
          <List.Section key={section} title={SECTION_TITLES[section]} subtitle={String(sections[section].length)}>
            {sections[section].map((task) => (
              <List.Item
                key={task.id}
                icon={Icon.Circle}
                title={task.title || "Untitled"}
                keywords={[...task.tags, projectsById.get(task.projectId)?.name ?? ""]}
                accessories={accessories(task, section, projectsById.get(task.projectId))}
                actions={<TaskActions cli={cli} task={task} act={act} onEdited={() => revalidate()} />}
              />
            ))}
          </List.Section>
        ))}
    </List>
  );
}

function accessories(task: Task, section: TaskSection, project: Project | undefined): List.Item.Accessory[] {
  const priority = PRIORITY_ICONS[task.priority];
  const day =
    section === "today"
      ? "Today"
      : fromLocalDate(task.dueDate ?? "").toLocaleDateString(undefined, {
          weekday: "short",
          month: "short",
          day: "numeric",
        });
  return [
    ...(priority ? [{ icon: priority, tooltip: `${PRIORITIES[task.priority]} priority` }] : []),
    ...(project ? [{ tag: { value: project.name, color: project.color }, tooltip: "Project" }] : []),
    {
      text: {
        value: task.dueTime ? `${day} ${task.dueTime}` : day,
        color: section === "overdue" ? Color.Red : undefined,
      },
      icon: Icon.Calendar,
      tooltip: "Due",
    },
  ];
}

const projectIcon = (project: Project): Image.ImageLike =>
  project.isInbox ? Icon.Tray : { source: Icon.Folder, tintColor: project.color };

function TaskActions({ cli, task, act, onEdited }: { cli: Cli; task: Task; act: Act; onEdited: () => void }) {
  const { id } = task;
  const reopen = () =>
    act(
      task,
      { done: "Reopened task", failed: "Could not reopen the task" },
      () => undoComplete(cli, task),
      (tasks) => [...without(id)(tasks), task],
    );
  /** `null` removes the due date and keeps the time, as MemryNote does (#7713); the task leaves the list. */
  const setDue = (date: Date | null) => {
    const dueDate = date ? localDate(date) : null;
    act(
      task,
      dueDate
        ? { done: "Rescheduled task", failed: "Could not reschedule the task" }
        : { done: "Removed the due date", failed: "Could not remove the due date" },
      () => updateTask(cli, id, { dueDate }),
      patched(id, { dueDate: dueDate ?? undefined }),
    );
  };
  const setPriority = (priority: Priority) =>
    act(
      task,
      { done: `Set priority to ${PRIORITIES[priority]}`, failed: "Could not set the priority" },
      () => updateTask(cli, id, { priority }),
      patched(id, { priority }),
    );
  return (
    <ActionPanel>
      <Action
        title="Complete Task"
        icon={Icon.CheckCircle}
        onAction={() =>
          act(
            task,
            undoable(task)
              ? { done: "Completed task", failed: "Could not complete the task", undo: reopen }
              : {
                  done: "Completed this occurrence",
                  failed: "Could not complete the task",
                  message: "A repeating task has no Undo. MemryNote adds the next occurrence unless the series ended.",
                },
            () => setCompleted(cli, id, true),
            without(id),
          )
        }
      />
      <Action
        title="Open in MemryNote"
        icon={Icon.AppWindow}
        shortcut={Keyboard.Shortcut.Common.Open}
        onAction={() => void performAction(openInApp(cli, taskLink(id)))}
      />
      <ActionPanel.Submenu
        title="Set Due Date"
        icon={Icon.Calendar}
        shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
      >
        {DUE_PRESETS.map(({ title, date }) => (
          <Action key={title} title={title} onAction={() => setDue(date(new Date()))} />
        ))}
        <Action.PickDate
          title="Pick Date…"
          type={Action.PickDate.Type.Date}
          onChange={(date) => date && setDue(date)}
        />
        {task.dueDate && <Action title="No Due Date" icon={Icon.XMarkCircle} onAction={() => setDue(null)} />}
      </ActionPanel.Submenu>
      <ActionPanel.Submenu title="Set Priority" icon={Icon.Flag} shortcut={{ modifiers: ["cmd", "shift"], key: "p" }}>
        {PRIORITIES.map((title, priority) => (
          <Action
            key={title}
            title={title}
            icon={priority === task.priority ? Icon.Checkmark : (PRIORITY_ICONS[priority] ?? Icon.Minus)}
            onAction={() => isPriority(priority) && setPriority(priority)}
          />
        ))}
      </ActionPanel.Submenu>
      <Action.Push
        title="Edit Task"
        icon={Icon.Pencil}
        shortcut={Keyboard.Shortcut.Common.Edit}
        target={<TaskForm cli={cli} task={task} onSaved={onEdited} />}
      />
      <Action.CopyToClipboard title="Copy Link" content={taskLink(id)} shortcut={Keyboard.Shortcut.Common.Copy} />
      <Action
        title="Delete Task"
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        shortcut={Keyboard.Shortcut.Common.Remove}
        onAction={() =>
          act(
            task,
            { done: "Deleted task", failed: "Could not delete the task" },
            () => deleteTask(cli, id),
            without(id),
            () =>
              confirmAlert({
                title: "Delete Task?",
                message: `"${task.title || "Untitled"}" and its subtasks will be deleted permanently.`,
                icon: Icon.Trash,
                primaryAction: { title: "Delete", style: Alert.ActionStyle.Destructive },
              }),
          )
        }
      />
    </ActionPanel>
  );
}
