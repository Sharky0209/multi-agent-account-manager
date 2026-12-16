import UIKit
import WebKit

/// Covers only the account content. A system edge recognizer owns the opening
/// gesture, so pans starting in a conversation continue to go to the web page.
final class SharkyDrawer: NSObject, UITableViewDataSource, UITableViewDelegate, UIGestureRecognizerDelegate {
  private weak var host: UIView?
  private let overlay = UIView()
  private let shade = UIButton(type: .custom)
  private let sheet = UIView()
  private let heading = UILabel()
  private let note = UILabel()
  private let retry = UIButton(type: .system)
  private let table = UITableView(frame: .zero, style: .plain)
  private var edge: UIScreenEdgePanGestureRecognizer!
  private var closePan: UIPanGestureRecognizer!
  private var rows: [[String: Any]] = []
  private var script = ""
  private var mode = ""
  private var requestId: UInt64 = 0
  private var progress: CGFloat = 0
  private var sideWidth: NSLayoutConstraint!
  var request: ((String, UInt64) -> Void)?
  var choose: ((String, [String: Any], String) -> Void)?

  init(host: UIView) {
    self.host = host
    super.init()
    edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(drag(_:)))
    edge.edges = .left
    edge.delegate = self
    host.addGestureRecognizer(edge)
    closePan = UIPanGestureRecognizer(target: self, action: #selector(drag(_:)))
    closePan.delegate = self
    sheet.addGestureRecognizer(closePan)
    overlay.isHidden = true
    overlay.accessibilityViewIsModal = true
    overlay.translatesAutoresizingMaskIntoConstraints = false
    host.addSubview(overlay)
    for item in [shade, sheet] {
      item.translatesAutoresizingMaskIntoConstraints = false
      overlay.addSubview(item)
    }
    shade.backgroundColor = UIColor.black.withAlphaComponent(0.64)
    shade.accessibilityLabel = "关闭抽屉"
    shade.addTarget(self, action: #selector(close), for: .touchUpInside)
    sheet.backgroundColor = Ocean.sea
    sheet.layer.borderColor = Ocean.cyan.cgColor
    sheet.layer.borderWidth = 1
    heading.font = .monospacedSystemFont(ofSize: 17, weight: .bold)
    heading.textColor = Ocean.cyan
    note.numberOfLines = 0
    note.font = .systemFont(ofSize: 14)
    note.textColor = Ocean.orange
    retry.setTitle("刷新", for: .normal)
    Ocean.button(retry)
    retry.addTarget(self, action: #selector(fetch), for: .touchUpInside)
    let exit = UIButton(type: .system)
    exit.setTitle("关闭", for: .normal)
    Ocean.button(exit)
    exit.addTarget(self, action: #selector(close), for: .touchUpInside)
    let bar = UIStackView(arrangedSubviews: [heading, retry, exit])
    bar.spacing = 8
    bar.alignment = .center
    for item in [bar, note, table] {
      item.translatesAutoresizingMaskIntoConstraints = false
      sheet.addSubview(item)
    }
    table.backgroundColor = .clear
    table.separatorColor = Ocean.tile
    table.rowHeight = 62
    table.dataSource = self
    table.delegate = self
    sideWidth = sheet.widthAnchor.constraint(equalToConstant: 320)
    NSLayoutConstraint.activate([
      overlay.topAnchor.constraint(equalTo: host.topAnchor),
      overlay.leadingAnchor.constraint(equalTo: host.leadingAnchor),
      overlay.bottomAnchor.constraint(equalTo: host.bottomAnchor),
      overlay.trailingAnchor.constraint(equalTo: host.trailingAnchor),
      shade.topAnchor.constraint(equalTo: overlay.topAnchor),
      shade.bottomAnchor.constraint(equalTo: overlay.bottomAnchor),
      shade.leadingAnchor.constraint(equalTo: overlay.leadingAnchor),
      shade.trailingAnchor.constraint(equalTo: overlay.trailingAnchor),
      sideWidth,
      sheet.leadingAnchor.constraint(equalTo: overlay.leadingAnchor),
      sheet.topAnchor.constraint(equalTo: overlay.topAnchor),
      sheet.bottomAnchor.constraint(equalTo: overlay.bottomAnchor),
      bar.topAnchor.constraint(equalTo: sheet.topAnchor, constant: 12),
      bar.leadingAnchor.constraint(equalTo: sheet.safeAreaLayoutGuide.leadingAnchor, constant: 14),
      bar.trailingAnchor.constraint(equalTo: sheet.trailingAnchor, constant: -12),
      note.topAnchor.constraint(equalTo: bar.bottomAnchor, constant: 12),
      note.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
      note.trailingAnchor.constraint(equalTo: bar.trailingAnchor),
      table.topAnchor.constraint(equalTo: note.bottomAnchor, constant: 4),
      table.leadingAnchor.constraint(equalTo: sheet.safeAreaLayoutGuide.leadingAnchor),
      table.trailingAnchor.constraint(equalTo: sheet.trailingAnchor),
      table.bottomAnchor.constraint(equalTo: sheet.safeAreaLayoutGuide.bottomAnchor),
    ])
  }

  func reset(muse: Bool) {
    mode = ""
    requestId += 1
    rows.removeAll()
    script = ""
    overlay.isHidden = true
    edge.isEnabled = muse
    table.reloadData()
    update(0)
  }

  func layout() {
    guard let host = host else { return }
    sideWidth.constant = min(380, max(256, host.bounds.width * 0.86))
    update(progress)
  }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
    let v = pan.velocity(in: host)
    if recognizer === closePan { return v.x < 0 && abs(v.x) > abs(v.y) }
    return overlay.isHidden && v.x >= 0
  }

  private func begin(_ panel: String) {
    guard let host = host else { return }
    host.endEditing(true)
    host.bringSubviewToFront(overlay)
    mode = panel
    heading.text = panel == "accounts" ? "切号" : "对话"
    overlay.isHidden = false
    layout()
    update(0)
    fetch()
  }

  func accounts() {
    begin("accounts")
    animate(to: 1)
  }

  @objc private func fetch() {
    requestId += 1
    rows.removeAll()
    note.text = "正在读取…"
    table.reloadData()
    request?(mode, requestId)
  }

  func receive(_ panel: String, _ body: [String: Any]) {
    guard !overlay.isHidden, mode == panel,
          (body["requestId"] as? NSNumber)?.uint64Value == requestId else { return }
    rows = body["items"] as? [[String: Any]] ?? []
    script = body["jump"] as? String ?? ""
    note.text = body["error"] as? String ?? (rows.isEmpty ? "暂无可选项" : "")
    table.reloadData()
    table.setContentOffset(.zero, animated: false)
  }

  @objc private func close() { animate(to: 0) }

  private func update(_ value: CGFloat) {
    progress = max(0, min(1, value))
    sheet.transform = CGAffineTransform(translationX: (progress - 1) * sideWidth.constant, y: 0)
    shade.alpha = progress
  }

  private func animate(to value: CGFloat) {
    UIView.animate(withDuration: 0.19, delay: 0, options: [.beginFromCurrentState, .curveEaseOut], animations: {
      self.update(value)
    }) { _ in
      if self.progress == 0 {
        self.overlay.isHidden = true
        self.rows.removeAll()
        self.table.reloadData()
      }
    }
  }

  @objc private func drag(_ pan: UIPanGestureRecognizer) {
    let opening = pan === edge
    switch pan.state {
    case .began:
      if opening { begin("sessions") }
    case .changed:
      update((opening ? 0 : 1) + pan.translation(in: host).x / sideWidth.constant)
    case .ended:
      let speed = pan.velocity(in: host).x
      animate(to: (speed > 380 || (speed > -380 && progress >= 0.45)) ? 1 : 0)
    case .cancelled, .failed: animate(to: opening ? 0 : 1)
    default: break
    }
  }

  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }

  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let row = rows[indexPath.row]
    let cell = tableView.dequeueReusableCell(withIdentifier: "sharky") ?? UITableViewCell(style: .subtitle, reuseIdentifier: "sharky")
    cell.backgroundColor = Ocean.sea
    cell.textLabel?.font = .systemFont(ofSize: 15, weight: .semibold)
    cell.textLabel?.textColor = .white
    cell.detailTextLabel?.textColor = Ocean.cyan
    let name = row["title"] as? String ?? ""
    cell.textLabel?.text = name
    cell.detailTextLabel?.text = ((row["pinned"] as? Bool == true) ? "置顶 · " : "") + (row["detail"] as? String ?? "")
    if row["unread"] as? Bool == true {
      let dot = UIView(frame: CGRect(x: 0, y: 0, width: 9, height: 9))
      dot.backgroundColor = Ocean.orange
      dot.accessibilityLabel = "未读"
      cell.accessoryView = dot
    } else { cell.accessoryView = nil }
    cell.imageView?.image = nil
    if mode == "accounts" {
      let avatar = (row["avatar"] as? String)?.split(separator: ",").last
        .flatMap { Data(base64Encoded: String($0)) }.flatMap { UIImage(data: $0) }
      let size = CGSize(width: 36, height: 36)
      cell.imageView?.image = UIGraphicsImageRenderer(size: size).image { ctx in
        let rect = CGRect(origin: .zero, size: size)
        Ocean.tile.setFill()
        ctx.fill(rect)
        if let photo = avatar { photo.draw(in: rect) }
        else {
          let initial = String(name.prefix(1)).uppercased() as NSString
          let attrs: [NSAttributedString.Key:Any] = [.font: UIFont.boldSystemFont(ofSize: 17), .foregroundColor: Ocean.cyan]
          let sz = initial.size(withAttributes: attrs)
          initial.draw(at: CGPoint(x: (36 - sz.width)/2, y: (36 - sz.height)/2), withAttributes: attrs)
        }
      }
    }
    return cell
  }

  func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    guard rows.indices.contains(indexPath.row) else { return }
    let row = rows[indexPath.row]
    tableView.deselectRow(at: indexPath, animated: false)
    choose?(mode, row, script)
    close()
  }
}

