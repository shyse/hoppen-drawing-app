# ハイブリッド同期方式 詳細設計書 (Hybrid Sync Specification)

本ドキュメントは、「Hoppen（ほっぺん）」における**「背景画像 ＋ 差分JSON」のハイブリッド同期方式**に関するシステムアーキテクチャ, データ構造, および通信シーケンスを定義する設計書です。

---

## 1. システムアーキテクチャ

本システムは、描画のリアルタイム同期（低遅延）と、途中入室時のロード負荷軽減（低トラフィック・低描画負荷）を両立するため、以下のコンポーネント構造をとっています。

```mermaid
sequenceDiagram
    autonumber
    actor UserA as ユーザーA (ブラウザ)
    actor UserB as ユーザーB (ブラウザ)
    participant Server as Node.js サーバー (Express/Socket.io)
    participant SSD as 永続ストレージ (サーバー SSD)

    Note over UserA, UserB: 1. リアルタイム描画フェーズ (軽量データ送信)
    UserA->>Server: draw-step (描画途中の連続点座標)
    Server-->>UserB: draw-step (リアルタイムブロードキャスト)
    
    UserA->>Server: draw-stroke (一筆完了時のストロークデータ)
    Server->>SSD: 差分JSONへ追記 (room_xxx_diff.json)
    Server-->>UserB: draw-stroke (ストロークデータ同期)

    Note over UserA, UserB: 2. 自動バックグラウンドマージフェーズ (5秒無操作または30本蓄積)
    Note over UserA: 無操作タイマー発火 (5秒経過)
    UserA->>Server: merge-canvas (Canvas全体のPNG画像データを送信)
    Server->>SSD: 画像ファイルを上書き保存 (room_xxx.png)<br>差分JSONファイルを削除
    Server-->>UserA: canvas-merged (マージ完了通知)
    Server-->>UserB: canvas-merged (マージ完了通知)
    Note over UserA, UserB: 各自のブラウザで差分ストロークキャッシュをクリア
```

### コンポーネントの役割
* **クライアント（ブラウザ）**:
  * 通常の線描画は軽量な「点データ」としてサーバーにブロードキャストします。
  * 描画が止まって5秒経過、あるいは未マージのストロークが30本に達した時点で、自身のCanvasを `toDataURL('image/png')` で画像化し、サーバーへアップロードします。
* **サーバー（Node.js/Express）**:
  * 差分ストロークは `data/room_<room_id>_diff.json` にJSON配列として追記・保存します。
  * `merge-canvas` 要求を受け取ると、Base64画像をデコードして `data/room_<room_id>.png` にPNG画像ファイルとして保存し、差分ストロークファイルを削除します。
  * 保存された画像ファイルは、Expressの静的ファイル配信機能を通じて、`/data/room_<room_id>.png` としてクライアントへ公開されます。

---

## 2. データ構造と通信プロトコル

### 2.1 差分ストローク (Stroke Object)
一筆分の描画データです。

```typescript
interface Point {
  x: number;
  y: number;
}

interface Stroke {
  id: string;      // 実行時に生成される一意なストロークID
  color: string;   // 線の色 (HEX値, 例: "#d63031")
  size: number;    // 線の太さ (例: 12)
  isEraser: boolean; // 消しゴムフラグ
  points: Point[]; // 座標点の配列
}
```

### 2.2 WebSocket メッセージ定義

#### ① `join-room` (クライアント ➔ サーバー)
入室時に送信します。
* **引数**: `roomId: string` (部屋ID)

#### ② `history` (サーバー ➔ クライアント)
入室完了時に、サーバーから現在の状態を一括送信します。
* **レスポンスデータ**:
```json
{
  "hasImage": true,
  "imageUrl": "/data/room_family-123.png?t=17000000000", // 画像URL (キャッシュバイパス用のタイムスタンプ付き)
  "diffStrokes": [
    // まだ画像にマージされていない最新のストローク配列 (Stroke[])
  ]
}
```

#### ③ `draw-step` (クライアント ⇄ サーバー)
ドラッグ（描画）中のリアルタイムな差分同期です。ファイルには保存されません。
* **送信データ**: `{ x0, y0, x1, y1, color, size, isEraser }`

#### ④ `draw-stroke` (クライアント ⇄ サーバー)
一筆描き終えた（PointerUp）瞬間に送信されます。サーバーはこれを受信すると `diffStrokes` 配列に追加し、JSONファイルに保存します。
* **送信データ**: `Stroke` オブジェクト

#### ⑤ `merge-canvas` (クライアント ➔ サーバー)
キャンバス画像をサーバーへ送信し、マージを要求します。
* **送信データ**: `base64Image: string` (DataURL形式のBase64 PNG画像データ)

#### ⑥ `canvas-merged` (サーバー ➔ 全クライアント)
マージが完了したことをルーム全員に通知します。
* **送信データ**: `{ imageUrl: string }` (更新された新しい背景画像のURL)

---

## 3. クライアント側のレンダリングアルゴリズム

クライアント（ブラウザ）は、Canvasの表示を崩さずに低負荷で描画するため、以下のロジックで Canvas を再描画（`redrawAllStrokes`）します。

1. **画面クリア**: Canvas全体をクリアします。
2. **背景画像の描画**: `hasBgImage` が真の場合、あらかじめ非同期でロード完了しておいた背景画像（`bgImageObj`）を `ctx.drawImage` でCanvas全体に描画します。
3. **差分ストロークの重ね書き**: `localHistory`（未マージのストローク配列）をループで回し、普通のペンまたは消しゴム（`destination-out`）の設定を適用しながら、画像の上に重ねて線を描画します。

```
[再描画のレイヤー順序]
  (上層)  [ 差分ストローク (最大30本) ]  ➔ Canvas上に線として描画
  (下層)  [ 背景画像 (room_xxx.png) ]     ➔ 背景として一枚絵を貼り付け
```

---

## 4. 例外処理と競合制御

### 4.1 複数ユーザーの同時マージ要求（競合対策）
複数ユーザーがほぼ同時に絵を描き終えた場合、全員のブラウザからほぼ同時に `merge-canvas`（画像データ）が送信され、サーバー側で古い画像が上書きされてしまう可能性があります。

* **対策案**:
  本アプリは少人数の家族間での利用（同時書き込みは多くて2〜3名）を想定しているため、最もシンプルで破綻しない「ラストライターワンス（最後に届いた画像を最新とする）」方式を採用しています。
  描画データはリアルタイムに全員の画面に同期（`draw-step`）されているため、各ブラウザが持っている「現在のキャンバスの見た目」はほぼ完全に一致しています。そのため、誰の画像でマージされても最終的な見た目に差異は生じず、競合による破綻は実用上問題になりません。

### 4.2 サーバーレス（モック）環境での動作保証
サーバーが起動していないローカル環境（`file:///` 接続）でも検証できるようにするため、`BroadcastChannel` を使って上記のイベントシーケンスをすべて同一PCの 別タブ間で疑似再現します。
`merge-canvas` が発生すると、送信元のタブが Base64 画像をブロードキャストし、受信した他のタブはそれを背景画像オブジェクトとしてロードし、自身の差分キャッシュをリセットします。
