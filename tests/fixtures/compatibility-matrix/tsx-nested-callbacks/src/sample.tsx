export function List(props: { items: string[]; onPick: (item: string) => void }) {
  return <ul>{props.items.map((item) => <li onClick={() => props.onPick(item)}>{item}</li>)}</ul>;
}

export const Row = (props: { id: string; onOpen: (id: string) => void }) => <button onClick={() => props.onOpen(props.id)}>{props.id}</button>;

export const Badge = (props: { count: number }) => <span>{props.count > 9 ? "9+" : props.count}</span>;
