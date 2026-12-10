import { createContext, useContext } from 'react';
import type { MeQuery } from '../graphql/queries/generated/me';

export const CurrentUserContext = createContext<MeQuery['me'] | null>(null);

export const useCurrentUser = () => useContext(CurrentUserContext);
