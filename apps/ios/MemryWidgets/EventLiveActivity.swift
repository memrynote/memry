import ActivityKit
import SwiftUI
import WidgetKit

// #4938. The Live Activity for the next event: the Lock Screen banner and the
// Dynamic Island, drawn by the views in `EventActivityViews`. Every region
// opens the event on its day in the activity's vault.

struct EventLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: EventActivityAttributes.self) { context in
            EventActivityLockScreenView(state: context.state, isStale: context.isStale)
                .widgetURL(context.attributes.url(context.state))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    EventActivityIsland.Expanded(state: context.state, isStale: context.isStale)
                }
            } compactLeading: {
                EventActivityIsland.Dot(state: context.state)
            } compactTrailing: {
                EventActivityIsland.Trailing(state: context.state, isStale: context.isStale)
            } minimal: {
                EventActivityIsland.Symbol(state: context.state)
            }
            .widgetURL(context.attributes.url(context.state))
            .keylineTint(context.state.item.hue.rail.color)
        }
    }
}
