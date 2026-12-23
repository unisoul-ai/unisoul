import type { JSX, ReactNode } from 'react';

export interface StateProps {
  title: ReactNode;
  /** One or two sentences under the title. */
  children?: ReactNode;
  /** A control under the text, e.g. a button to try again. */
  action?: ReactNode;
}

export interface EmptyStateProps extends StateProps {
  /** Why it is empty, as `data-kind` for styling and tests. Default `empty`. */
  kind?: string;
}

/** Shown in place of content when there is none, and that is not a fault. */
export function EmptyState({ kind = 'empty', ...props }: EmptyStateProps): JSX.Element {
  return (
    <div className="usb-state" data-kind={kind}>
      <StateBody {...props} />
    </div>
  );
}

/** Shown in place of content that could not be read. Announced as an alert. */
export function ErrorState(props: StateProps): JSX.Element {
  return (
    <div className="usb-state" data-kind="error" role="alert">
      <StateBody {...props} />
    </div>
  );
}

/** Shown while content is being read. Announced as a status. */
export function LoadingState(props: StateProps): JSX.Element {
  return (
    <div className="usb-state" data-kind="loading" role="status">
      <StateBody {...props} />
    </div>
  );
}

function StateBody({ title, children, action }: StateProps): JSX.Element {
  return (
    <>
      <p className="usb-state-title">{title}</p>
      {children ? <p>{children}</p> : null}
      {action ? <div className="usb-state-action">{action}</div> : null}
    </>
  );
}
