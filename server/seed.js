/* 首次启动时写入一套示例数据，方便立刻看到效果（可一键清空） */
const D = require('./db');

const SUR = '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤'.split('');
const GIVEN = ['伟','芳','娜','秀英','敏','静','丽','强','磊','军','洋','勇','艳','杰','娟','涛','明','超','秀兰','霞','平','刚','桂英','建国','文','辉','红','玉','鹏','宇','浩','晨','雪','婷','佳','鑫','悦','博','琳','帅'];
const DEPT = ['研发部', '市场部', '销售部', '财务部', '人力资源部', '客户成功部', '供应链部', '法务部'];
const POS = ['专员', '高级专员', '主管', '经理', '高级经理', '总监', '实习生'];
const CITY = ['北京', '上海', '广州', '深圳', '杭州', '成都', '武汉', '西安', '南京', '苏州'];
const INDUSTRY = ['制造业', '零售电商', '金融服务', '医疗健康', '教育培训', '物流运输', '政企服务', '文化传媒'];
const LEVEL = ['战略客户', '重点客户', '普通客户', '待激活'];
const PRODUCT = ['数据中台标准版', '数据中台企业版', 'BI 分析模块', '数据治理套件', 'API 网关', '运维托管服务', '定制开发服务'];
const STATUS = ['已签约', '已回款', '交付中', '待审批', '已关闭'];
const OWNER = ['张伟', '李娜', '王强', '刘洋', '陈静', '赵磊'];

let seed = 20250906;
function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
const pick = a => a[Math.floor(rnd() * a.length)];
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
function date(startYear, endYear) {
  const y = int(startYear, endYear), m = int(1, 12), d = int(1, 28);
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
const name = () => pick(SUR) + pick(GIVEN) + (rnd() > 0.75 ? pick(GIVEN) : '');

function run() {
  if (D.listTables().length) return false;

  D.createTable({
    name: 'employees', label: '员工档案', note: '示例数据｜公司人员基础信息', seeded: 1,
    columns: [
      { name: 'emp_no', label: '工号', type: 'TEXT' },
      { name: 'name', label: '姓名', type: 'TEXT' },
      { name: 'dept', label: '部门', type: 'TEXT' },
      { name: 'position', label: '岗位', type: 'TEXT' },
      { name: 'city', label: '工作城市', type: 'TEXT' },
      { name: 'salary', label: '月薪(元)', type: 'REAL' },
      { name: 'hired_at', label: '入职日期', type: 'DATE' },
      { name: 'active', label: '在职状态', type: 'TEXT' }
    ]
  });
  const emps = [];
  for (let i = 1; i <= 48; i++) emps.push({
    emp_no: 'E' + String(1000 + i), name: name(), dept: pick(DEPT), position: pick(POS),
    city: pick(CITY), salary: int(8, 45) * 1000, hired_at: date(2016, 2026),
    active: rnd() > 0.12 ? '在职' : '离职'
  });
  D.insertMany('employees', emps);

  D.createTable({
    name: 'customers', label: '客户信息', note: '示例数据｜客户主数据与等级', seeded: 1,
    columns: [
      { name: 'code', label: '客户编号', type: 'TEXT' },
      { name: 'company', label: '公司名称', type: 'TEXT' },
      { name: 'contact', label: '联系人', type: 'TEXT' },
      { name: 'phone', label: '联系电话', type: 'TEXT' },
      { name: 'industry', label: '所属行业', type: 'TEXT' },
      { name: 'level', label: '客户等级', type: 'TEXT' },
      { name: 'amount', label: '年度合同额(万元)', type: 'REAL' },
      { name: 'owner', label: '负责人', type: 'TEXT' }
    ]
  });
  const PRE = ['宏远', '金鼎', '中天', '华信', '恒盛', '博远', '联创', '天成', '嘉禾', '锐驰', '云图', '海纳'];
  const SUF = ['科技有限公司', '集团股份有限公司', '实业有限公司', '信息技术有限公司', '制造有限公司'];
  const custs = [];
  for (let i = 1; i <= 36; i++) {
    const co = pick(PRE) + pick(PRE) + pick(SUF);
    custs.push({
      code: 'C' + String(200 + i), company: co, contact: name(),
      phone: '1' + pick(['3', '5', '7', '8', '9']) + String(int(10000000, 99999999)),
      industry: pick(INDUSTRY), level: pick(LEVEL), amount: int(5, 900) + Math.round(rnd() * 100) / 100,
      owner: pick(OWNER)
    });
  }
  D.insertMany('customers', custs);

  D.createTable({
    name: 'orders', label: '销售订单', note: '示例数据｜订单流水', seeded: 1,
    columns: [
      { name: 'order_no', label: '订单编号', type: 'TEXT' },
      { name: 'customer', label: '客户名称', type: 'TEXT' },
      { name: 'product', label: '产品/服务', type: 'TEXT' },
      { name: 'qty', label: '数量', type: 'INTEGER' },
      { name: 'price', label: '单价(元)', type: 'REAL' },
      { name: 'amount', label: '金额(元)', type: 'REAL' },
      { name: 'status', label: '订单状态', type: 'TEXT' },
      { name: 'created', label: '下单日期', type: 'DATE' },
      { name: 'owner', label: '销售负责人', type: 'TEXT' }
    ]
  });
  const ords = [];
  for (let i = 1; i <= 120; i++) {
    const qty = int(1, 20), price = int(3, 60) * 5000;
    ords.push({
      order_no: 'SO-2026-' + String(10000 + i), customer: pick(custs).company, product: pick(PRODUCT),
      qty, price, amount: qty * price, status: pick(STATUS),
      created: date(2025, 2026), owner: pick(OWNER)
    });
  }
  D.insertMany('orders', ords);

  D.log('初始化', '示例数据', '员工48 / 客户36 / 订单120');
  return true;
}

module.exports = { run };
if (require.main === module) { console.log(run() ? '示例数据已写入' : '已有数据表，跳过'); }
