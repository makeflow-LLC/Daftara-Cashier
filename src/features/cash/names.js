import { OWNER_DRAWER } from '../../domain/cash.js';
import { staffName } from '../../domain/staff.js';
import { app } from '../../core/app.js';

/** اسم صاحب الصندوق من مفتاحه («صندوق لكل موظف» — domain/cash.js). */
export const drawerName = (key) => staffName(app.shop?.settings?.staff, key === OWNER_DRAWER ? null : key);
