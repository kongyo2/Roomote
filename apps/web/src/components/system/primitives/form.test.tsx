import { render, screen } from '@testing-library/react';
import { useForm } from 'react-hook-form';

import { Form, FormControl, FormField, FormItem, FormMessage } from './form';
import { Input } from './input';

function NameForm({ error }: { error?: string }) {
  const form = useForm({
    defaultValues: { name: '' },
    errors: error ? { name: { type: 'custom', message: error } } : undefined,
  });

  return (
    <Form {...form}>
      <FormField
        control={form.control}
        name="name"
        render={({ field }) => (
          <FormItem>
            <FormControl>
              <Input aria-label="Name" {...field} />
            </FormControl>
            <FormMessage data-testid="message" />
          </FormItem>
        )}
      />
    </Form>
  );
}

describe('FormMessage', () => {
  it('marks a field error with a decorative icon beside the text', () => {
    render(<NameForm error="Name is required" />);

    const message = screen.getByText('Name is required');

    expect(message.querySelector('svg[aria-hidden]')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveAccessibleDescription(
      'Name is required',
    );
  });

  it('renders nothing for a valid field', () => {
    render(<NameForm />);

    expect(screen.queryByTestId('message')).not.toBeInTheDocument();
  });
});
