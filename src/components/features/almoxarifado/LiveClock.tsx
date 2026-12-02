import React, { useEffect, useState } from 'react';

interface LiveClockProps {
  showDate?: boolean;
  timeClassName?: string;
  dateClassName?: string;
  className?: string;
}

/**
 * Relógio ao vivo isolado para evitar re-renderizações em árvore a cada segundo.
 */
export function LiveClock({
  showDate = false,
  timeClassName,
  dateClassName,
  className
}: LiveClockProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (!showDate) {
    return (
      <time className={timeClassName || className}>
        {now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
      </time>
    );
  }

  return (
    <div className={className}>
      <div className={timeClassName}>
        {now.toLocaleTimeString('pt-BR')}
      </div>
      <div className={dateClassName}>
        {now.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })}
      </div>
    </div>
  );
}

export function useSecondsTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
