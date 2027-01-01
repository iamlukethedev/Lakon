import { api } from './shared/api';
import { List, QueryScreen, TextField, rules, useQuery } from './ui';
import { FormBlock, Item, Label } from './lakon/runtime';

type Task = { id: string; title: string; done: boolean };

export default function Tasks() {
  const query = useQuery<Task[]>('/tasks');
  return (
    <QueryScreen query={query} scroll>
      {tasks => (
        <>
          <List
            data={tasks}
            keyExtractor={task => task.id}
            emptyMessage="Nothing to do"
            renderItem={task => (
              <Item>
                <Label value={task.title} bold={!task.done} tone={task.done ? 'muted' : undefined} />
              </Item>
            )}
          />
          <FormBlock
            data={[tasks]}
            button="Add"
            initial={{ title: '' }}
            rules={() => ({ title: [rules.required(), rules.maxLength(100)] })}
            submit={async (values, reset) => {
              await api('/tasks', { method: 'POST', body: values });
              await query.refresh();
              reset();
            }}
          >
            {form => <TextField label="Title" {...form.field('title')} />}
          </FormBlock>
        </>
      )}
    </QueryScreen>
  );
}
