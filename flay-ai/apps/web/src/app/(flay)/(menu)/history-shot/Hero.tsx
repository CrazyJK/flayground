import styles from "./history-shot.module.css";

/**
 * 탭 맨 위의 요약 상자
 * @param title 제목
 * @param description 제목 아래 설명
 * @param stats [값, 이름] 목록
 * @param children 통계 다음에 올 내용
 */
export default function Hero({
  title,
  description,
  stats,
  className,
  children,
}: {
  title: string;
  description: string;
  stats: [string | number, string][];
  className: string;
  children: React.ReactNode;
}) {
  return (
    <section className={`${styles.hero} ${className}`}>
      <div className={styles.title}>
        <h3>{title}</h3>
        <p>{description}</p>
      </div>
      <div className={styles.stats}>
        {stats.map(([value, label]) => (
          <div key={label}>
            <b>{value.toLocaleString()}</b>
            <span>{label}</span>
          </div>
        ))}
      </div>
      {children}
    </section>
  );
}
