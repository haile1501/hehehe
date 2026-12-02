import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  ContestStructure,
  ContestStructureDoc,
} from './schemas/contest-structure.schema';

@Injectable()
export class ContestStructureService {
  constructor(
    @InjectModel(ContestStructure.name)
    private readonly contestModel: Model<ContestStructureDoc>,
  ) {}

  async create(data: Partial<ContestStructure>) {
    return this.contestModel.create({
      name: data.name || 'Đề thi mới',
      round1: data.round1 || { questions: [] },
      round2: data.round2 || { questions: [] },
      round3: data.round3 || { questions: [] },
    });
  }

  async findAll() {
    return this.contestModel.find().sort({ createdDate: -1 });
  }

  async findById(id: string) {
    const result = await this.contestModel.findById(id);
    if (!result) {
      throw new NotFoundException('ContestStructure not found');
    }
    return result;
  }

  async update(id: string, data: Partial<ContestStructure>) {
    const updated = await this.contestModel.findByIdAndUpdate(id, data, {
      new: true,
    });
    if (!updated) {
      throw new NotFoundException('ContestStructure not found');
    }
    return updated;
  }

  async delete(id: string) {
    return this.contestModel.findByIdAndDelete(id);
  }
}
