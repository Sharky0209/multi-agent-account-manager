//! Exercise the real request/response framing and stream wait loop. No service,
//! login state or WebView is involved. Both peers live on a loopback socket.
use super::*;
use serde_json::json;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::protocol::Role;

type Transport = snow::StatelessTransportState;

fn local_pair() -> (Transport, Transport) {
  let builder = || snow::Builder::new(NOISE_PATTERN.parse().unwrap());
  let a = builder().generate_keypair().unwrap();
  let b = builder().generate_keypair().unwrap();
  let mut client = builder().local_private_key(&a.private).build_initiator().unwrap();
  let mut peer = builder().local_private_key(&b.private).build_responder().unwrap();
  let mut buf = [0; 1024];
  let n = client.write_message(&[], &mut buf).unwrap();
  peer.read_message(&buf[..n], &mut []).unwrap();
  let n = peer.write_message(&[], &mut buf).unwrap();
  client.read_message(&buf[..n], &mut []).unwrap();
  let n = client.write_message(&[], &mut buf).unwrap();
  peer.read_message(&buf[..n], &mut []).unwrap();
  (
    client.into_stateless_transport_mode().unwrap(),
    peer.into_stateless_transport_mode().unwrap(),
  )
}

fn request(peer: &Transport, nonce: u64, raw: &[u8]) -> (u64, String) {
  let mut plain = vec![0; raw.len()];
  let n = peer.read_message(nonce, raw, &mut plain).unwrap();
  let chunk = pb_decode(&plain[..n]).unwrap();
  let service = pb_decode(pb_get(&chunk, 4).unwrap().bytes.unwrap()).unwrap();
  let frame = pb_decode(pb_get(&service, 2).unwrap().bytes.unwrap()).unwrap();
  let stream_id = pb_get(&frame, 1).unwrap().int.unwrap();
  let app = pb_decode(pb_get(&frame, 2).unwrap().bytes.unwrap()).unwrap();
  assert_eq!(pb_get(&app, 1).unwrap().bytes.unwrap(), b"GET");
  let path = std::str::from_utf8(pb_get(&app, 2).unwrap().bytes.unwrap()).unwrap();
  (stream_id, path.to_string())
}

fn response(peer: &Transport, nonce: u64, stream: u64, body: &[u8]) -> Message {
  let http = PbWriter::new().uint(1, 200).bytes(3, body).bool(4, true).finish();
  let frame = PbWriter::new().uint(1, stream).bytes(3, &http).finish();
  let service = PbWriter::new().bytes(1, &frame).finish();
  let plain = PbWriter::new().bytes(4, &service).finish();
  let mut encrypted = vec![0; plain.len() + 16];
  let len = peer.write_message(nonce, &plain, &mut encrypted).unwrap();
  encrypted.truncate(len);
  Message::Binary(encrypted.into())
}

#[tokio::test]
async fn approval_polling_cannot_starve_group_history_on_a_quiet_socket() {
  let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
  let client = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
  let (socket, _) = listener.accept().await.unwrap();
  let mut server = WebSocketStream::from_raw_socket(socket, Role::Server, None).await;
  let (transport, peer) = local_pair();
  let receipt = GroupReceipt {
    session_id: "side".into(),
    node_id: "round".into(),
  };
  let mut conn = MuseNoiseConn {
    group_turn: Some(receipt.clone()),
    ws: WebSocketStream::from_raw_socket(MaybeTlsStream::Plain(client), Role::Client, None).await,
    transport,
    send_nonce: 0,
    recv_nonce: 0,
    assemblies: HashMap::new(),
    next_stream_id: 3,
    sub_line_buf: String::new(),
    queued_sub_lines: VecDeque::new(),
    ended_stream_ids: HashSet::new(),
    stream_errors: HashMap::new(),
  };

  // Only an end-of-response ACK. No further frames unless the app asks.
  server.send(response(&peer, 0, 2, &[])).await.unwrap();
  let serve = async {
    for nonce in 0.. {
      let msg = server.next().await.unwrap().unwrap();
      let (stream, path) = request(&peer, nonce, &msg.into_data());
      let body = match path.as_str() {
        "/approvals" => json!({"approvals":[]}),
        "/chat/history?limit=15&session_id=side" => json!({"data":{"messages":[
          {"role":"assistant","content":"older turn"},
          {"role":"user","node_id":"round","session_id":"side"},
          {"role":"assistant","content":"private","session_id":"main"},
          {"role":"assistant","content":"current reply"},
          {"role":"user","node_id":"next"},
          {"role":"assistant","content":"another turn"}
        ]}}),
        unexpected => panic!("unexpected lookup: {unexpected}"),
      };
      server
        .send(response(&peer, nonce + 1, stream, body.to_string().as_bytes()))
        .await
        .unwrap();
    }
  };
  let run = stream_muse_reply_with_session(
    &mut conn,
    None,
    "",
    receipt.node_id,
    Some(receipt.session_id),
    None,
    HashSet::new(),
    Some(2),
    None,
  );
  tokio::select! {
    _ = serve => panic!("unexpected server shutdown"),
    result = tokio::time::timeout(Duration::from_secs(12), run) => {
      let ProtocolOutcome::Ok(reply) = result.expect("history recovery missed its polling window")
        else { panic!("history lookup failed") };
      assert_eq!(reply.text, "current reply");
      assert!(reply.media.is_empty());
    }
  }
}
