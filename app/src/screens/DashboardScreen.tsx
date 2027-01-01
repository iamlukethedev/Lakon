import type { ScreenProps } from '../shared/navigation';
import type { Delivery, Stats } from '../shared/types';
import {
  BarChart,
  combineQueries,
  formatMoney,
  formatPercent,
  formatTime,
  formatWeekday,
  Grid,
  List,
  ListRow,
  QueryScreen,
  Section,
  StatTile,
  useQuery,
} from '../ui';

export default function DashboardScreen({ navigation }: ScreenProps<'Dashboard'>) {
  const query = combineQueries(useQuery<Stats>('/stats'), useQuery<Delivery[]>('/deliveries?day=today'));

  return (
    <QueryScreen query={query} scroll>
      {([stats, deliveries]) => {
        const late = deliveries
          .filter((delivery) => delivery.status !== 'delivered' && Date.parse(delivery.dueAt) < Date.now())
          .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));

        return (
          <>
            <Grid columns={2}>
              <StatTile label="Open orders" value={stats.openOrders} />
              <StatTile label="Delivered today" value={stats.deliveredToday} />
              <StatTile label="Revenue today" value={formatMoney(stats.revenueToday)} />
              <StatTile label="On-time rate" value={formatPercent(stats.onTimeRate)} />
            </Grid>
            <Section title="This week">
              <BarChart
                data={stats.week.map(({ day, delivered }) => ({ label: formatWeekday(day), value: delivered }))}
                emptyMessage="No deliveries this week"
              />
            </Section>
            <Section title={`Late (${late.length})`}>
              <List
                scrollable={false}
                data={late}
                keyExtractor={(delivery) => delivery.id}
                emptyMessage="Nothing late"
                renderItem={(delivery) => (
                  <ListRow
                    title={delivery.customer}
                    subtitle={delivery.driver}
                    value={formatTime(delivery.dueAt)}
                    valueTone="danger"
                    onPress={() => navigation.navigate('OrderDetail', { orderId: delivery.orderId })}
                  />
                )}
              />
            </Section>
          </>
        );
      }}
    </QueryScreen>
  );
}
