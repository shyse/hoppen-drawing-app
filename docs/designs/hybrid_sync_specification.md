# hoppen システムアーキテクチャ & 詳細設計書 (System Architecture Specification)

本ドキュメントは、リアルタイムお絵描きアプリ「**hoppen（ほっぺん）**」におけるシステムアーキテクチャ、データモデル、描画パイプライン、通信プロトコル、およびジェスチャー制御の最新仕様を定義する設計書です。

---

## 1. システム概要 & 設計思想

### 1.1 アプリケーションの目的
- 家族や離れたユーザー同士が、リアルタイムに同じキャンバスでお絵描き・コミュニケーションを楽しむ軽量Webアプリケーション。
- スマートフォン、タブレット、PCなど多様なデバイスに対応し、直感的でストレスのない操作性を提供します。

### 1.2 コア設計思想
1. **線の不消失（Zero Stroke Loss）**:
   - 追記型ベクターストローク（Append-Only Vector Store）を採用し、複数ユーザーの同時描画や高速連続描画でも線が一切消えません。
2. **端末非依存の共通ワールド座標系（Virtual Canvas Space）**:
   - 3000 × 2000 px の広大な共通仮想座標空間を持ち、端末の画面サイズや解像度に関わらず同じ位置・同じ比率で線が同期されます。
3. **ピンチズーム & パンの直感的操作性**:
   - スマートフォンでの2本指ピンチイン/アウト・パン、PCでのマウスホイール・Spaceドラッグに対応。
4. **低遅延・高信頼通信**:
   - メモリファーストの即時ブロードキャストと非同期デバウンス永続化により、サーバー負荷を極小化しつつ遅延ゼロのリアルタイム同期を実現します。

---

## 2. システムアーキテクチャ

```mermaid
sequenceDiagram
    autonumber
    actor UserA as ユーザーA (スマホ)
    actor UserB as ユーザーB (PC)
    participant Server as Node.js サーバー (Express/Socket.io)
    participant Memory as メモリキャッシュ (roomCache)
    participant Storage as 永続ストレージ (data/room_xxx.json)

    Note over UserA, UserB: 1. 部屋入室 & 履歴同期
    UserA->>Server: join-room (roomId)
    Server->>Memory: 部屋データ取得 (未ロード時はStorageから読込)
    Memory-->>Server: strokes 配列
    Server-->>UserA: history ({ strokes })
    Note over UserA: ワールドキャンバスに全ストロークを再構築

    Note over UserA, UserB: 2. リアルタイム描画フェーズ (指を動かした時)
    UserA->>UserA: ローカルワールドキャンバスへ即時増分描画
    UserA->>Server: draw-step ({ x0, y0, x1, y1, color, size, isEraser })
    Server-->>UserB: draw-step (リアルタイムブロードキャスト)
    Note over UserB: 受信した線分を相手のワールドキャンバスへ即時増分描画

    Note over UserA, UserB: 3. ストローク確定フェーズ (指を離した時)
    UserA->>Server: draw-stroke (Stroke オブジェクト)
    Server->>Memory: strokes.push(stroke)
    Server-->>UserB: draw-stroke (ストローク確定通知)
    Server->>Storage: 非同期デバウンス保存 (150ms後 バックグラウンド書込)
    Note over UserA, UserB: localHistory に追加・Undoスタック更新

    Note over UserA, UserB: 4. マルチタッチ (ピンチズーム移行時)
    Note over UserA: 2本目の指を検出 ➔ 先行ストロークをローカル破棄
    UserA->>Server: cancel-stroke
    Server-->>UserB: cancel-stroke
    Note over UserB: 相手画面の未確定リアルタイム線分を即時消去
```

---

## 3. データ構造と通信プロトコル

### 3.1 ストロークデータモデル (Stroke Object)
一筆分の完全なベクターデータ構造です。

```typescript
interface Point {
  x: number; // ワールド座標 X (0 〜 3000)
  y: number; // ワールド座標 Y (0 〜 2000)
}

interface Stroke {
  id: string;        // UUID形式の一意なストロークID (例: "1787415110164_abc123")
  color: string;     // 描画色 (例: "#2d3436", "#d63031", "#0984e3")
  size: number;      // 線の太さ (4: 細, 12: 普通, 28: 太)
  isEraser: boolean; // 消しゴムモードフラグ
  points: Point[];   // ストロークを構成する全座標点配列 (1点の場合は点打点)
}
```

### 3.2 WebSocket イベント定義

| イベント名 | 送信元 ➔ 送信先 | ペイロード | 説明 |
| :--- | :--- | :--- | :--- |
| `join-room` | クライアント ➔ サーバー | `roomId: string` | 部屋への参加要求 |
| `history` | サーバー ➔ クライアント | `{ strokes: Stroke[] }` | 参加時の全ストローク履歴の一括配信 |
| `draw-step` | クライアント ⇄ サーバー | `{ x0, y0, x1, y1, color, size, isEraser }` | ペン移動中のリアルタイム微小線分同期（揮発性・非保存） |
| `draw-stroke` | クライアント ⇄ サーバー | `Stroke` | ストローク確定時の完全データ送信（メモリ追記＆永続化） |
| `cancel-stroke` | クライアント ⇄ サーバー | なし | ピンチズーム等でのストローク破棄通知（相手画面の線分即時クリア） |
| `undo-stroke` | クライアント ⇄ サーバー | なし（S➔C: `{ strokeId, strokes }`） | 直前ストロークの取り消し同期 |
| `clear-canvas` | クライアント ⇄ サーバー | なし | 全ストローク消去同期 |
| `cursor-move` | クライアント ⇄ サーバー | `{ userId, x, y }` | 他ユーザーのペン先カーソル位置のリアルタイム表示 |
| `cursor-remove`| クライアント ⇄ サーバー | `{ userId }` | 離脱時・指離し時のカーソル消去 |

---

## 4. 座標変換 & レンダリングパイプライン

### 4.1 ワールド座標系（Virtual Canvas）
- **解像度**: 固定 3000 × 2000 px（`WORLD_WIDTH` × `WORLD_HEIGHT`）。
- **オフスクリーンキャンバス（`worldCanvas`）**:
  - 全ストロークの実データが描画されるマスターキャンバス。
  - 通常の線描画は増分（Incremental Draw）で直接描画されるため、ストローク数が増えても描画負荷は一定（O(1)）です。

### 4.2 座標変換システム
```javascript
// スクリーン座標（ブラウザ上のDOM座標） ➔ ワールド座標
function screenToWorld(sx, sy) {
  return {
    x: (sx - panX) / scale,
    y: (sy - panY) / scale
  };
}

// ワールド座標 ➔ スクリーン座標
function worldToScreen(wx, wy) {
  return {
    x: wx * scale + panX,
    y: wy * scale + panY
  };
}
```

### 4.3 60fps レンダリングスケジューラー（`scheduleRender`）
描画更新要求が集中した場合でもメインスレッド/GPUの過負荷によるフレームドロップ（描画欠落）を防ぐため、`requestAnimationFrame` によるスロットリング描画を実装しています。

```javascript
let isRenderScheduled = false;

function scheduleRender() {
  if (!isRenderScheduled) {
    isRenderScheduled = true;
    requestAnimationFrame(() => {
      renderViewport();
      isRenderScheduled = false;
    });
  }
}
```

---

## 5. マルチタッチ制御 & ジェスチャー仕様

### 5.1 ポインタ状態管理
- `activePointers: Map<pointerId, { x, y }>` で画面上の全ポインタを厳密に管理。
- **1本指（`activePointers.size === 1`）**:
  - 通常のお絵描きストローク。
- **2本指以上（`activePointers.size >= 2`）**:
  - ピンチズーム ＆ パンスクロールモードへ即時移行。
  - **面塗り防止仕様**: 進行中だったストロークは `cancelDrawingStroke()` で即座に完全破棄され、サーバーへ `cancel-stroke` が通知されます。

### 5.2 ズーム制御
- **ズーム倍率範囲**: 10%（0.1x） 〜 300%（3.0x）
- **フローティングUI**: 画面右下のコントローラー（`+`, `−`, `全体`, `100%`, 倍率バッジ）でワンタップ操作可能。

---

## 6. ユーザーインターフェース & レスポンシブ設計

### 6.1 ツールバー構造（高さ56px / スマホ時68px 2段）
- **カラーパレット**: 黒（`#2d3436`）、赤（`#d63031`）、青（`#0984e3`）、消しゴム（`🧼`）の4色構成。
- **太さパレット**: 細い（4px）、普通（12px）、太い（28px）。
- **アクションパレット**: もどる（Undo）、消す（Clear Modal確認付き）、招待（URLコピー）。

### 6.2 ブレークポイント設計
- **PC / タブレット横（769px〜）**: 1行水平スリムレイアウト（高さ56px）。
- **タブレット縦 / 大画面スマホ（481px〜768px）**: 柔軟な自動折り返しレイアウト。
- **小型スマートフォン（〜480px）**: 2段スマートレイアウト（上段: カラー、下段: 太さ & アクション）により、**画面の90%以上を描画領域として確保**。

---

## 7. サーバーアーキテクチャ & 永続化

### 7.1 メモリファースト＆非同期デバウンス永続化
- **高速応答**: ストローク受信時はメモリ配列（`roomCache[roomId].strokes`）に即座に追加し、一切のディスクI/O待ちなしで他クライアントへ即時中継（レイテンシ < 1ms）。
- **安全な永続化**: 150msの静止後、またはバックグラウンドで `fs.writeFile`（非同期JSON保存）を実行し、イベントループを一切ブロックしません。

### 7.2 ホットリロード設定（`nodemon.json`）
- `data/*`, `*.json`, `public/*` を監視除外（`ignore`）に設定し、ストローク保存によるサーバー再起動ループを完全に遮断。

---

## 8. デプロイ & Docker構成

### 8.1 マルチステージ Dockerfile
- `base`: `node:20-alpine`
- `development`: 開発環境（`nodemon` によるサーバー監視）
- `production-builder`: 本番用依存関係ビルド（`npm install --omit=dev`）
- `production`: 最小フットプリント本番実行環境

### 8.2 Docker Compose 設定
- **開発用**: `docker-compose.yml`（ポート `APP_PORT:-3000`、ボリュームマウント有効）
- **本番用**: `docker-compose.prod.yml`（環境変数分離、再起動ポリシー `always`、自己完結イメージ）
