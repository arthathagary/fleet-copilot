import { migrate, pool } from './index'
import { topics } from '../streaming'
try {
  await migrate()
  await topics()
} finally {
  await pool.end()
}
