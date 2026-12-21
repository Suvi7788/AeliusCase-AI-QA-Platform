import { Select, type SelectProps } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { get } from '../api';

type StoryRow = { id: number; title: string };

/**
 * Searchable user story picker (same look as the Reports tab's): lists the stories the platform has retrieved as
 * "US<id> — <title>". Typing filters by id or by any part of the title. A value that is not in the list (e.g. from a
 * link) is still shown, as "US<id>".
 */
export function StorySelect({
  value,
  onChange,
  ...rest
}: Omit<SelectProps, 'data' | 'value' | 'onChange'> & { value: number | '' | null | undefined; onChange: (id: number | null) => void }) {
  const { data = [] } = useQuery<StoryRow[]>({ queryKey: ['stories'], queryFn: () => get('/api/stories') });
  const options = [...data].sort((a, b) => b.id - a.id).map((s) => ({ value: String(s.id), label: `US${s.id} — ${s.title}` }));
  const current = value ? String(value) : null;
  if (current && !options.some((o) => o.value === current)) options.unshift({ value: current, label: `US${current}` });
  return (
    <Select
      searchable
      clearable
      placeholder="Search ID or title"
      nothingFoundMessage="No matching user story"
      comboboxProps={{ width: 460, position: 'bottom-start' }}
      {...rest}
      data={options}
      value={current}
      onChange={(v) => onChange(v ? Number(v) : null)}
    />
  );
}
