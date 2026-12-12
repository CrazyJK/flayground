/**
 * 상태 점 + 라벨 표시.
 * @param label 항목 이름
 * @param up 연결 여부(null 이면 확인 중)
 * @param extra 라벨 뒤에 붙일 부가 문구(선택)
 */
export default function StatusDot({
  label,
  up,
  extra,
}: {
  label: string;
  up: boolean | null;
  extra?: string;
}) {
  return (
    <span className="flex items-center gap-1.5 text-sm">
      <span
        aria-hidden
        className={`h-2 w-2 rounded-full ${up ? "bg-primary" : "bg-muted-foreground/40"}`}
      />
      <span className="font-semibold">{label}</span>
      <span className="text-muted-foreground">
        {up === null ? "확인 중" : up ? "켜짐" : "꺼짐"}
      </span>
      {extra && <span className="font-mono text-xs text-muted-foreground">{extra}</span>}
    </span>
  );
}
