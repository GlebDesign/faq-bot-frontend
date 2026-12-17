import { Link } from 'react-router-dom';
import { Heading, Panel } from '../ui';
export function UnavailableFeature({ title, message }: { title: string; message: string }) {
  return (
    <>
      <Heading title={title} />
      <Panel>
        <p>{message}</p>
        <Link className="button button--secondary" to="/app">
          К проектам
        </Link>
      </Panel>
    </>
  );
}
