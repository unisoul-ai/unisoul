import type { JSX, ReactNode } from 'react';

export interface CardDetail {
  /** Names the value for screen readers, e.g. `Assignee`. Not shown. */
  label: string;
  value: ReactNode;
}

export interface CardProps {
  title: ReactNode;
  /** The element to render. Use `li` inside a list. Default `div`. */
  as?: 'div' | 'li' | 'article';
  /** A short reference above the title, e.g. `DEV-12`. */
  reference?: ReactNode;
  /** Shown at the end of the reference line, e.g. a `PriorityLabel`. */
  label?: ReactNode;
  /** Short facts under the title, on one line. */
  details?: readonly CardDetail[];
  /** Anything else, under the details. */
  children?: ReactNode;
}

/** A bordered card: a reference line, a title and a line of details. */
export function Card(props: CardProps): JSX.Element {
  const { title, as: Element = 'div', reference, label, details = [], children } = props;
  return (
    <Element className="usb-card">
      {reference || label ? (
        <p className="usb-card-top">
          {reference ? <span className="usb-ref">{reference}</span> : null}
          {label}
        </p>
      ) : null}
      <p className="usb-card-title">{title}</p>
      {details.length > 0 ? (
        <dl className="usb-card-meta">
          {details.map((detail) => (
            <div key={detail.label}>
              <dt>{detail.label}</dt>
              <dd>{detail.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {children}
    </Element>
  );
}
