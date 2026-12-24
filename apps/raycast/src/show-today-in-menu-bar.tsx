import { Icon, launchCommand, LaunchType, MenuBarExtra, open } from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { useState } from "react";
import { itemLink } from "./agenda";
import type { Cli } from "./cli/locate";
import { performAction, readinessNotice } from "./cli/readiness-ui";
import { taskLink } from "./links";
import { eventTitle, loadToday, menuTitle, taskDue, todayMenu } from "./menu-bar";
import type { Task } from "./model/task";
import { openInApp } from "./open-in-app";

const ICON = Icon.CheckList;

const launch = (title: string, name: string) => () =>
  void performAction({ title, run: () => launchCommand({ name, type: LaunchType.UserInitiated }) });

/**
 * Raycast runs this every 10 minutes (`interval`) and unloads it once `isLoading` is false. The
 * cached menu shows at once; a failed refresh keeps it and only logs: no toast, no HUD, no dialog,
 * because a background run has no one to show them to.
 */
export default function Command() {
  // Raycast loads the command for each run, so the moment it loaded is the moment the menu is for.
  const [now] = useState(() => new Date());
  const { data, error, isLoading } = useCachedPromise(loadToday, [], {
    onError: (failure) => console.warn("Show Today in Menu Bar could not refresh; keeping the last menu", failure),
  });
  if (!data) {
    return (
      <MenuBarExtra icon={ICON} isLoading={isLoading} tooltip="MemryNote">
        {error && <MenuBarExtra.Item title="Could not reach MemryNote" subtitle={error.message} />}
      </MenuBarExtra>
    );
  }
  if (data.state !== "ready") {
    const { title, action } = readinessNotice(data);
    return (
      <MenuBarExtra icon={ICON} isLoading={isLoading} tooltip={title}>
        <MenuBarExtra.Item title={title} />
        <MenuBarExtra.Item title={action.title} onAction={() => void performAction(action)} />
      </MenuBarExtra>
    );
  }
  const { cli } = data;
  const menu = todayMenu(data, now);
  const openLink = (link: string) => () => void performAction(openInApp(cli, link));
  const taskItem = (task: Task) => (
    <MenuBarExtra.Item
      key={task.id}
      icon={Icon.Circle}
      title={task.title || "Untitled"}
      subtitle={taskDue(task, now)}
      onAction={openLink(taskLink(task.id))}
    />
  );
  return (
    <MenuBarExtra
      icon={ICON}
      title={menuTitle(menu.count)}
      tooltip={menu.count === 1 ? "1 task due" : `${menu.count} tasks due`}
      isLoading={isLoading}
    >
      {menu.nextEvent && (
        <MenuBarExtra.Section title="Next Event">
          <MenuBarExtra.Item
            icon={Icon.Calendar}
            title={eventTitle(menu.nextEvent)}
            onAction={openLink(itemLink(menu.nextEvent))}
          />
        </MenuBarExtra.Section>
      )}
      {menu.overdue.length > 0 && (
        <MenuBarExtra.Section title="Overdue">{menu.overdue.map(taskItem)}</MenuBarExtra.Section>
      )}
      {menu.today.length > 0 && <MenuBarExtra.Section title="Today">{menu.today.map(taskItem)}</MenuBarExtra.Section>}
      <MenuBarExtra.Section>
        <MenuBarExtra.Item icon={Icon.List} title="Show All Tasks" onAction={launch("Show Tasks", "show-tasks")} />
      </MenuBarExtra.Section>
      <MenuBarExtra.Section>
        <MenuBarExtra.Item
          icon={Icon.Tray}
          title="Capture to Inbox"
          onAction={launch("Capture to Inbox", "capture-to-inbox")}
        />
        <MenuBarExtra.Item icon={Icon.AppWindow} title="Open MemryNote" onAction={() => void openApp(cli)} />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}

/** The app the CLI came from; a CLI Path outside an app bundle opens whichever app macOS has for `memry://`. */
const openApp = (cli: Cli) =>
  performAction({ title: "Open MemryNote", run: () => (cli.app ? open(cli.app) : open("memry://open")) });
