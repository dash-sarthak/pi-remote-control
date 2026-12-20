import { Redirect, useRouter } from 'expo-router';

import { Body, ListRow, Loading, Screen } from '@/components/ui';
import { useConnection, useWhenOpen } from '@/state/connection';

/** Home: the laptop's allowlisted projects; sends an unpaired phone to pairing. */
export default function ProjectsScreen() {
  const { view } = useConnection();
  if (view.phase === 'loading') return <Loading />;
  if (view.phase === 'unpaired') return <Redirect href="/pair" />;
  return <ProjectList />;
}

function ProjectList() {
  const router = useRouter();
  const { data, error } = useWhenOpen((client) => client.request({ type: 'list_projects' }));
  return (
    <Screen>
      {error === undefined ? null : <Body tone="error">{error.message}</Body>}
      {data === undefined ? (
        <Loading caption="Loading projects…" />
      ) : data.projects.length === 0 ? (
        <Body tone="muted">
          The bridge has no projects. Add folders to “projects” in its config.
        </Body>
      ) : (
        data.projects.map((project) => (
          <ListRow
            key={project.cwd}
            title={project.name}
            subtitle={project.cwd}
            onPress={() => {
              router.push({
                pathname: '/project',
                params: { cwd: project.cwd, name: project.name },
              });
            }}
          />
        ))
      )}
    </Screen>
  );
}
