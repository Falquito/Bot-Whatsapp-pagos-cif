import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
} from 'typeorm';
import { User } from './user.entity';

@Entity()
export class Payment {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  phoneNumber: string; // El número de quien envió el mensaje

  @Column()
  senderName: string; // El nombre de usuario en WhatsApp

  @Column('decimal')
  amount: number;

  @CreateDateColumn()
  createdAt: Date;
  @Column({ nullable: true })
  proofPath: string;

  @Column({ default: false })
  estadoPago: boolean; // false = Debe, true = Pagó

  @Column({ nullable: true })
  description: string; // Ej: "Asado", "Regalo Jefe"
  //Relaciones

  @ManyToOne(() => User, (user) => user.payments)
  user: User;
}
