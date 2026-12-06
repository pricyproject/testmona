import { useParams } from 'react-router-dom';
import { TestCases as TestCasesPage } from './test-cases/TestCasesPage';

export function TestCases() {
  const { projectId } = useParams();
  return <TestCasesPage key={projectId} />;
}
