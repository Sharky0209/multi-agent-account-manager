import ActivityKit
import SwiftUI
import WidgetKit

struct SharkyTodoAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    var total: Int
    var urgent: Int
    var updatedAtMs: Int64
  }
  var title: String
}

@available(iOS 16.2, *)
struct SharkyLiveActivityView: View {
  let context: ActivityViewContext<SharkyTodoAttributes>
  var body: some View {
    HStack(spacing: 10) {
      Image(systemName: "bubble.left.and.bubble.right.fill").foregroundStyle(.cyan)
      VStack(alignment: .leading, spacing: 2) {
        Text("微信待办").font(.headline).foregroundStyle(.white)
        Text("待回复 \(context.state.total) · 紧急 \(context.state.urgent)")
          .font(.caption).foregroundStyle(.orange)
      }
      Spacer()
    }.padding()
  }
}

@available(iOS 16.2, *)
@main
struct SharkyLiveActivityBundle: WidgetBundle {
  var body: some Widget { SharkyLiveActivity() }
}

@available(iOS 16.2, *)
struct SharkyLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: SharkyTodoAttributes.self) { context in
      SharkyLiveActivityView(context: context)
        .activityBackgroundTint(Color(red: 0.02, green: 0.11, blue: 0.16))
        .activitySystemActionForegroundColor(.cyan)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { Image(systemName: "bubble.left.fill").foregroundStyle(.cyan) }
        DynamicIslandExpandedRegion(.center) { Text("待回复 \(context.state.total)").font(.caption).foregroundStyle(.white) }
        DynamicIslandExpandedRegion(.trailing) { Text("紧急 \(context.state.urgent)").font(.caption).foregroundStyle(.orange) }
        DynamicIslandExpandedRegion(.bottom) { Text(context.isStale ? "打开 Sharky 刷新待办" : "Sharky 微信待办").font(.caption2).foregroundStyle(.cyan) }
      } compactLeading: { Image(systemName: "bubble.left.fill").foregroundStyle(.cyan) }
        compactTrailing: { Text("\(context.state.total)").foregroundStyle(.orange) }
        minimal: { Image(systemName: "bubble.left.fill").foregroundStyle(.cyan) }
    }
  }
}
