import type { WeatherTimeseriesDetailError } from "./p2-weather-timeseries-unit.types";

// 火山の解説と南海トラフの情報と地震の解説（U-M の seismicText、P4-QUAKE-COMMENTARY-TEXT-001）の本文を返す API（P3-BULLETIN-TEXT-API-001）。streamId は publisher が照合して外してから owner へ渡す。
// id は view の subject。revision は view の source の inputId・reportDateTimeRaw・controlDateTimeRaw を順に並べた JSON 配列の文字列で、
// 時刻の欄を含めるのは P3-BT-D-KEY の決めのまま（決めた時は inputId の採番が起動ごとに戻っていた。P3-FINAL-REVIEW-FIX-001 の後は、保存から戻したどの inputId よりも大きい番号から振る。保存に届かなかった番号は次の起動でもう一度振られうる）。
// 1 件が 1 応答に収まる（P3-BT-RES-01）ので page を持たない。
export type BulletinTextRequest = Readonly<{ unit: "U-V" | "U-N" | "U-M"; part: "text"; id: string; revision: string }>;

// text・nextAdvisory と U-M の comment・counts（行の順と欄の字）は state の字のまま。電文に無い欄は null。切り詰めの有無は view の見出しの truncated で読む。
export type BulletinTextResponse =
  | Readonly<{ kind: "ok"; part: "text"; id: string; revision: string; text: string | null; nextAdvisory: string | null }>
  | Readonly<{ kind: "ok"; part: "text"; id: string; revision: string; text: string | null; nextAdvisory: string | null; comment: string | null; counts: readonly import("./p3-local-bulletins-unit.types").EarthquakeCountRow[] }> // U-M（P4-QCT-D-RESPONSE=A）
  | WeatherTimeseriesDetailError;
