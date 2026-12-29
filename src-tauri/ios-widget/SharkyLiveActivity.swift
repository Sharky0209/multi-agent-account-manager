import ActivityKit
import SwiftUI
import WidgetKit

struct SharkyTodoAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var total: Int
    var urgent: Int
    var updatedAtMs: Int64
    var drafting: String?
    var draftStartedAtMs: Int64?
  }
  var title: String
}

private let foam = Color(red: 0.40, green: 0.93, blue: 0.94)
private let amber = Color(red: 1, green: 0.66, blue: 0.29)
private let mist = Color(red: 0.68, green: 0.82, blue: 0.87)

// The fin and two short wave crests stay legible at minimal-island size.
private struct Fin: Shape {
  func path(in rect: CGRect) -> Path {
    let unit = min(rect.width, rect.height) / 16
    var path = Path()
    func bar(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) {
      path.addRect(CGRect(x: rect.minX + x * unit, y: rect.minY + y * unit,
                          width: w * unit, height: h * unit))
    }
    bar(8, 2, 4, 2)
    bar(6, 4, 5, 2)
    bar(5, 6, 6, 2)
    bar(3, 8, 9, 2)
    bar(0, 11, 5, 2)
    bar(5, 12, 5, 2)
    bar(10, 11, 6, 2)
    return path
  }
}

private struct Tally: View {
  let value: Int
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let label = Text(verbatim: String(value)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.65)
    if #available(iOS 17.0, *), !reduceMotion {
      label.contentTransition(.numericText(value: Double(value)))
        .animation(.easeOut(duration: 0.32), value: value)
    } else {
      label
    }
  }
}

@available(iOS 16.2, *)
private struct Board {
  let context: ActivityViewContext<SharkyTodoAttributes>

  // This window matches the host's staleDate. The system renders time
  // progress even when the app isn't running. No client-side polling timer.
  var range: ClosedRange<Date> {
    let refreshed = Date(timeIntervalSince1970: Double(context.state.updatedAtMs) / 1000)
    return refreshed...refreshed.addingTimeInterval(300)
  }

  var stale: Bool { context.isStale || Date() >= range.upperBound }
  var accent: Color { stale ? mist : (draft != nil || context.state.urgent > 0 ? amber : foam) }

  var task: String? {
    switch context.state.drafting {
    case "muse-running", "muse-approval", "muse-done": return "Muse"
    case "codex-done": return "Codex"
    case "work": return "WORK"
    default: return nil
    }
  }
  var status: String {
    switch context.state.drafting {
    case "muse-running": return "正在回复"
    case "muse-approval": return "等待确认"
    case "work": return "需要君迁处理"
    default: return "已完成"
    }
  }
  var draft: (name: String, compact: String, started: Date)? {
    guard !stale, let code = context.state.drafting,
          let ms = context.state.draftStartedAtMs else { return nil }
    let started = Date(timeIntervalSince1970: Double(ms) / 1000)
    guard started < range.upperBound else { return nil }
    switch code {
    case "muse-running": return ("Muse", "Muse", started)
    case "muse": return ("Muse", "Muse", started)
    case "dot": return ("ChatGPT · Dot", "Dot", started)
    case "gpt": return ("GPT API", "GPT", started)
    case "api": return ("自定义 API", "API", started)
    case "gemini": return ("Gemini", "Gemini", started)
    default: return nil
    }
  }

  func elapsed(since start: Date) -> some View {
    Text(timerInterval: start...range.upperBound, countsDown: false, showsHours: false)
      .monospacedDigit().frame(width: 44, alignment: .trailing)
      .foregroundStyle(amber)
  }

  @ViewBuilder
  var mark: some View {
    if stale {
      Image(systemName: "clock.arrow.circlepath").foregroundStyle(mist).accessibilityLabel("待办已过期")
    } else if let draft {
      Image(systemName: "pencil.line").foregroundStyle(amber)
        .accessibilityLabel("\(draft.name) 正在起草")
    } else {
      Fin().fill(accent).frame(width: 20, height: 20)
        .accessibilityLabel("微信待回复 \(context.state.total) 条，紧急 \(context.state.urgent) 条")
    }
  }

  @ViewBuilder
  var counts: some View {
    if stale {
      Text("数据已过期").font(.subheadline).foregroundStyle(mist)
    } else if let task {
      HStack {
        Text(verbatim: task).font(.headline).foregroundStyle(foam)
        Text(verbatim: status).font(.headline).foregroundStyle(.white)
        if task == "WORK" { Tally(value: context.state.total).foregroundStyle(amber) }
      }
    } else if draft != nil && context.state.total == 0 {
      Text("微信回复建议").font(.headline).foregroundStyle(foam)
    } else {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Tally(value: context.state.total).foregroundStyle(foam)
        Text("待回复").font(.caption).foregroundStyle(.white)
        Spacer(minLength: 10)
        Tally(value: context.state.urgent).foregroundStyle(context.state.urgent > 0 ? amber : mist)
        Text("紧急").font(.caption).foregroundStyle(.white)
      }
      .font(.system(.title2, design: .rounded).weight(.bold))
      .accessibilityElement(children: .combine)
    }
  }

  @ViewBuilder
  var freshness: some View {
    if stale {
      Text("打开 Sharky 同步状态").font(.caption).foregroundStyle(foam)
    } else if let draft {
      HStack(spacing: 7) {
        Text(verbatim: draft.name).fontWeight(.bold).foregroundStyle(amber)
        Text(task == nil ? "正在起草" : status).foregroundStyle(.white)
        Spacer(minLength: 4)
        elapsed(since: draft.started)
      }.font(.subheadline).lineLimit(1).minimumScaleFactor(0.8)
    } else {
      HStack(spacing: 8) {
        Text("距上次同步").lineLimit(1)
        Text(timerInterval: range, countsDown: false, showsHours: false)
          .monospacedDigit().frame(width: 46, alignment: .leading)
        ProgressView(timerInterval: range, countsDown: false) {
          EmptyView()
        } currentValueLabel: {
          EmptyView()
        }
        .tint(foam)
        .accessibilityHidden(true)
      }.font(.caption).foregroundStyle(mist)
    }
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
      let board = Board(context: context)
      VStack(alignment: .leading, spacing: 9) {
        HStack(spacing: 7) {
          board.mark
          Text(context.attributes.title).font(.system(.headline, design: .rounded)).foregroundStyle(foam)
          Spacer()
          Text(board.task ?? "微信待办").font(.subheadline.weight(.medium)).foregroundStyle(.white)
        }
        board.counts
        board.freshness
      }
      .padding(.horizontal, 18).padding(.vertical, 12)
      .background(LinearGradient(colors: [foam.opacity(0.10), Color.clear],
                                  startPoint: .topLeading, endPoint: .bottomTrailing))
      .activityBackgroundTint(Color(red: 0.02, green: 0.10, blue: 0.16))
      .activitySystemActionForegroundColor(.cyan)
    } dynamicIsland: { context in
      let board = Board(context: context)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 5) {
            board.mark
            Text(context.attributes.title).font(.caption.bold()).foregroundStyle(foam)
          }
        }
        DynamicIslandExpandedRegion(.trailing) {
          Text(board.task ?? "微信待办").font(.caption).foregroundStyle(mist)
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 6) {
            board.counts
            board.freshness
          }.padding(.horizontal, 4)
        }
      } compactLeading: {
        if let task = board.task, !board.stale {
          Text(verbatim: task).font(.caption.bold()).foregroundStyle(foam)
        } else if let draft = board.draft {
          Text(verbatim: draft.compact).font(.caption.bold()).foregroundStyle(amber)
            .lineLimit(1).minimumScaleFactor(0.8)
        } else {
          board.mark
        }
      } compactTrailing: {
        if board.stale {
          Text("刷新").font(.caption2).foregroundStyle(mist)
        } else if let draft = board.draft {
          board.elapsed(since: draft.started).font(.caption.bold())
        } else {
          if board.task != nil && board.task != "WORK" {
            Text(verbatim: board.status).font(.caption.bold()).foregroundStyle(foam)
          } else {
            Tally(value: context.state.total).font(.headline).foregroundStyle(board.accent)
          }
        }
      } minimal: {
        board.mark
      }
      .keylineTint(board.accent)
    }
  }
}
