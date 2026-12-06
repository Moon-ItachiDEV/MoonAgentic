import type { ReactNode } from "react";
import "./preferences.css";

/*
 * The settings pages in the « Préférences » style: a title with a grey sentence under it, then
 * sections, each a title, a short grey sentence and a white card of lines. A line is its title
 * with a grey description, and its control on the right. A page takes the style with
 * `PrefPage`; the `.gl2` titles and `.ins` cards already in it take it too (v2/preferences.css).
 */

/** The page: its grey sentence under the title the settings already show, then its sections. */
export function PrefPage(props: { text?: ReactNode; children: ReactNode }) {
  return (
    <div className="pf">
      {props.text && <p className="pfsub">{props.text}</p>}
      {props.children}
    </div>
  );
}

/** One section: its title, its grey sentence, an action on the right, then its card. */
export function PrefSection(props: {
  title: string;
  text?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="pfs" aria-label={props.title}>
      <div className="pfh">
        <div className="pfht">
          <h2>{props.title}</h2>
          {props.text && <p>{props.text}</p>}
        </div>
        {props.action}
      </div>
      <div className="ins">{props.children}</div>
    </section>
  );
}

/** One line of a card: what it sets, a grey word on it, then its control. */
export function PrefRow(props: {
  title: ReactNode;
  text?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`it ro pfr${props.className ? ` ${props.className}` : ""}`}>
      <span className="tx">
        {props.title}
        {props.text && <small>{props.text}</small>}
      </span>
      {props.children && <span className="pfc">{props.children}</span>}
    </div>
  );
}
