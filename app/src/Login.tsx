import { House } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from './azrty/ui.tsx';
import { type Me, post } from './hub.ts';
import { Field, Input, Problem, useTask } from './parts.tsx';

/** The first person to open a new home makes the owner's account. Everyone after that logs in. */
export function Login({ firstTime, onIn }: { firstTime: boolean; onIn: (me: Me) => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const task = useTask();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    task.run(async () => {
      if (firstTime && password !== again) throw new Error('The two passwords are not the same');
      const { me } = await post(firstTime ? '/api/first-owner' : '/api/login', { name, password });
      if (me) onIn(me);
    });
  };
  return (
    <main className="login">
      <form className="az-card login__card" onSubmit={submit}>
        <span className="brand">
          <House size={20} aria-hidden /> Homehub
        </span>
        <div>
          <h1 className="type-h2">{firstTime ? 'Make your account' : 'Log in'}</h1>
          <p className="quiet">
            {firstTime
              ? 'You will own this home. You can add other people later. Everything stays on this computer.'
              : 'Use the name and password of your Homehub account.'}
          </p>
        </div>
        <Problem error={task.error} />
        <Field label="Your name">
          <Input autoComplete="username" required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Password" hint={firstTime ? 'At least 8 characters.' : undefined}>
          <Input
            type="password"
            autoComplete={firstTime ? 'new-password' : 'current-password'}
            required
            minLength={firstTime ? 8 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {firstTime && (
          <Field label="Password again">
            <Input
              type="password"
              autoComplete="new-password"
              required
              value={again}
              onChange={(e) => setAgain(e.target.value)}
            />
          </Field>
        )}
        <Button type="submit" disabled={task.busy}>
          {firstTime ? 'Start' : 'Log in'}
        </Button>
      </form>
    </main>
  );
}
