import { motion, useReducedMotion } from 'framer-motion';
import { ArrowUpRight, DollarSign, ShoppingBag, Users } from 'lucide-react';

const stats = [
  {
    title: 'Total Kas Santri',
    value: 'Rp 12.480.000',
    detail: 'Akumulasi tabungan santri',
    change: '12,8',
    Icon: ShoppingBag,
    tone: 'emerald',
  },
  {
    title: 'Setoran Bulan Ini',
    value: 'Rp 3.250.000',
    detail: 'Setoran wali bulan ini',
    change: '8,2',
    Icon: DollarSign,
    tone: 'blue',
  },
  {
    title: 'Penarikan Bulan Ini',
    value: 'Rp 1.180.000',
    detail: 'Penarikan santri bulan ini',
    change: '3,4',
    Icon: ArrowUpRight,
    tone: 'violet',
  },
  {
    title: 'Santri Aktif',
    value: '128',
    detail: 'Santri terdaftar',
    change: '5,6',
    Icon: Users,
    tone: 'amber',
  },
];

const containerVariants = {
  hidden: {},
  visible: {
    transition: { staggerChildren: 0.09, delayChildren: 0.08 },
  },
};

const cardVariants = {
  hidden: { opacity: 0, y: 18 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.42, ease: [0.22, 1, 0.36, 1] },
  },
};

function StatCard({ stat, reduceMotion }) {
  const { Icon } = stat;

  return (
    <motion.article
      className={`stat-card stat-card--${stat.tone}`}
      variants={cardVariants}
      whileHover={reduceMotion ? undefined : { y: -5, scale: 1.012 }}
      transition={{ type: 'spring', stiffness: 320, damping: 24 }}
    >
      <div className="stat-card__top">
        <span className="stat-card__label">{stat.title}</span>
        <motion.span
          className="stat-card__icon"
          whileHover={reduceMotion ? undefined : { rotate: -8, scale: 1.08 }}
          transition={{ type: 'spring', stiffness: 360, damping: 18 }}
        >
          <Icon size={19} strokeWidth={1.9} aria-hidden="true" />
        </motion.span>
      </div>
      <p className="stat-card__value">{stat.value}</p>
      <div className="stat-card__bottom">
        <p className="stat-card__detail">{stat.detail}</p>
        <span className="stat-card__change">
          <ArrowUpRight size={14} strokeWidth={2.2} aria-hidden="true" />
          {stat.change}%
        </span>
      </div>
      <span className="stat-card__glow" aria-hidden="true" />
    </motion.article>
  );
}

export default function App() {
  const reduceMotion = useReducedMotion();

  return (
    <main className="page-shell">
      <div className="ambient ambient--top" aria-hidden="true" />
      <div className="ambient ambient--bottom" aria-hidden="true" />

      <motion.section
        className="dashboard"
        initial={reduceMotion ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: 'easeOut' }}
      >
        <header className="dashboard-header">
          <div>
            <p className="eyebrow">PLUS <span>•</span> PANTAU LAJUR UANG SANTRI</p>
            <h1>Ringkasan keuangan</h1>
            <p className="dashboard-subtitle">Pantau tabungan dan aktivitas santri dalam satu tempat.</p>
          </div>
          <span className="demo-badge"><span /> PROTOTIPE · DATA CONTOH</span>
        </header>

        <motion.div
          className="stats-grid"
          variants={containerVariants}
          initial={reduceMotion ? false : 'hidden'}
          animate="visible"
        >
          {stats.map((stat) => (
            <StatCard key={stat.title} stat={stat} reduceMotion={reduceMotion} />
          ))}
        </motion.div>

        <footer className="dashboard-footer">
          <span><span className="status-dot" /> Tampilan demo, belum terhubung ke data asli</span>
          <span>PLUS · by MINION&apos;S</span>
        </footer>
      </motion.section>
    </main>
  );
}
